"use server";

/**
 * KSN-LANDED-COST-V1 — Server Actions for Pricing Simulator Actions & Trading Operational Cost Confirmation
 * Task ID: KSN-LC-002 (Agent 2)
 * Consumes Agent 1's authoritative engine (@/lib/landed-cost-v1) & server actions.
 */

import { revalidatePath } from "next/cache";
import { verifyAdminSession, getAdminStaffContext } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { revalidateAllProductPaths } from "@/lib/product/revalidate";
import { getProductCostSummary } from "@/lib/landed-cost/actions";
import { resolveProductPricing } from "@/lib/product/pricing-resolver";
import {
  LANDED_COST_CONTRACT_VERSION,
  calculateExpressLandedCost,
  calculateOceanFclLandedCost,
  calculateTargetMarginPricing,
  computeLandedCostInputsFingerprint,
  resolveEffectiveTargetMargins,
  type ContainerType,
  type GlobalImportCostSettings,
  type LandedCostCalculationResult,
  type OperationalCostCandidatePayload,
  type ProductLandedCostEstimateRecord,
  type ProductLandedCostOverrides,
  type ProductLogisticsInput,
  type ShippingMethodId,
  type TargetMarginPricingResult,
} from "./index";
import {
  getGlobalImportCostSettingsAction,
  getProductLandedCostEstimateAction,
} from "./server-actions";
import {
  computeOperationalCostRelevanceFingerprint,
  resolveCatalogEstimateCost,
  resolveTradingEffectiveCostState,
  type EffectiveOperationalCostResolution,
  type OperationalConfirmationMethod,
  type TradingCostCandidateRecord,
} from "./trading-simulator-helpers";

async function verifyCostWriteAuthorization(userId: string): Promise<{ roles: string[]; editorName: string }> {
  const staff = await getAdminStaffContext();
  const admin = createAdminClient();
  const { data: roleRows } = await admin
    .from("staff_roles")
    .select("role")
    .eq("staff_id", userId);

  const roles = (roleRows ?? []).map((r: any) => String(r.role));
  const isExecutiveOnly = roles.length > 0 && roles.every((r) => r === "executive_viewer");
  if (isExecutiveOnly) {
    throw new Error("권한이 없습니다. 조회 전용(Executive Viewer) 계정은 원가 설정 및 확정을 수행할 수 없습니다.");
  }
  return {
    roles,
    editorName: staff?.name || "Admin",
  };
}

function extractProductLogistics(product: any): ProductLogisticsInput {
  const num = (v: any): number | null => {
    if (v === null || v === undefined || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };
  return {
    packageWidthCm: num(product.package_width),
    packageDepthCm: num(product.package_depth),
    packageHeightCm: num(product.package_height),
    packageWeightG: num(product.package_weight),
    cartonPackQty: num(product.carton_pack_qty),
    cartonWidthCm: num(product.carton_width),
    cartonDepthCm: num(product.carton_depth),
    cartonHeightCm: num(product.carton_height),
    cartonWeightKg: num(product.carton_weight),
  };
}

// ============================================================================
// 1. SECTION 10: APPLY TO CATALOG (Pricing Simulator -> Product Catalog)
// ============================================================================
export interface ApplySimulationToCatalogInput {
  productId: string;
  shippingMethod: ShippingMethodId;
  simulatedLandedCostUsd: number;
  calculationResult: LandedCostCalculationResult;
  overrides: ProductLandedCostOverrides;
  sourceSimulationId?: string | null;
  /** Required to be true when Catalog currently uses MANUAL estimation mode and user opts to replace it. */
  overwriteManualMode?: boolean;
  note?: string | null;
}

/**
 * Applies a Pricing Simulator calculation to Product Catalog planning fields ONLY (`product_landed_cost_estimates`).
 * NEVER modifies supplier FOB, logistics master data, Trading confirmed operational cost, or selling prices.
 */
export async function applySimulationToCatalogAction(
  input: ApplySimulationToCatalogInput
): Promise<{
  success: boolean;
  requiresManualOverwriteConfirmation?: boolean;
  existingManualCostUsd?: number | null;
  error?: string;
}> {
  const session = await verifyAdminSession();
  const { editorName } = await verifyCostWriteAuthorization(session.userId);

  if (!input.productId) {
    return { success: false, error: "연결된 상품(Product)을 먼저 선택해 주세요." };
  }
  if (!Number.isFinite(input.simulatedLandedCostUsd) || input.simulatedLandedCostUsd <= 0) {
    return { success: false, error: "유효한 시뮬레이션 Landed Cost($0 초과)가 필요합니다." };
  }

  const admin = createAdminClient();
  const { data: prod, error: prodErr } = await admin
    .from("products")
    .select(
      "id, name, price_usd_fob, package_width, package_depth, package_height, package_weight, carton_pack_qty, carton_width, carton_depth, carton_height, carton_weight"
    )
    .eq("id", input.productId)
    .maybeSingle();

  if (prodErr || !prod) {
    return { success: false, error: "대상 상품을 찾을 수 없습니다." };
  }

  const { record: existingRecord, tableReady } = await getProductLandedCostEstimateAction(input.productId);
  if (!tableReady) {
    return {
      success: false,
      error: "DB 마이그레이션(0206_ksn_landed_cost_v1_foundation.sql)이 아직 적용되지 않았습니다.",
    };
  }

  // Guard: If Catalog currently uses a manual estimate, require explicit selection/confirmation
  if (existingRecord?.estimationMode === "MANUAL" && !input.overwriteManualMode) {
    return {
      success: false,
      requiresManualOverwriteConfirmation: true,
      existingManualCostUsd: existingRecord.manualLandedCostUsd,
      error:
        "현재 카탈로그는 수동 예상 원가(Manual Estimate) 모드를 사용 중입니다. 시뮬레이션 결과로 전환하려면 명시적 확인이 필요합니다.",
    };
  }

  const { settings } = await getGlobalImportCostSettingsAction();
  const logistics = extractProductLogistics(prod);
  const fobUsd = prod.price_usd_fob !== null && prod.price_usd_fob !== undefined ? Number(prod.price_usd_fob) : null;
  const now = new Date().toISOString();

  // Compute authoritative fingerprint for Catalog stale detection
  const activeContainerType = input.overrides.containerType || settings.defaultContainerType;
  const activeContainerCfg = settings.containers[activeContainerType] || null;
  const fingerprint = computeLandedCostInputsFingerprint({
    fobUnitCostUsd: fobUsd,
    logistics,
    settingsVersion: settings.version,
    dutyEstimationBasis: settings.dutyEstimationBasis,
    containerConfigSnapshot: activeContainerCfg
      ? {
          containerType: activeContainerCfg.containerType,
          totalLogisticsCostUsd: activeContainerCfg.totalLogisticsCostUsd,
          availableCargoCbm: activeContainerCfg.availableCargoCbm,
          maxPayloadKg: activeContainerCfg.maxPayloadKg,
          loadingEfficiencyPct: activeContainerCfg.loadingEfficiencyPct,
        }
      : null,
    overrides: input.overrides,
  });

  // For Express simulations, persist as MANUAL mode with manual_source = 'SAVED_SIMULATION' so Catalog preserves exact simulated value & provenance;
  // For Ocean FCL, persist overrides + authoritative AUTO snapshot.
  const isOcean = input.shippingMethod === "OCEAN_FCL";
  const payload: Record<string, any> = {
    product_id: input.productId,
    estimation_mode: isOcean ? "AUTO" : "MANUAL",
    shipping_method: input.shippingMethod,
    override_container_type: isOcean ? input.overrides.containerType ?? null : existingRecord?.overrides.containerType ?? null,
    override_duty_rate_pct: input.overrides.dutyRatePct ?? null,
    override_logistics_cost_usd: isOcean ? input.overrides.logisticsCostUsd ?? null : existingRecord?.overrides.logisticsCostUsd ?? null,
    override_import_quantity: input.overrides.importQuantity ?? null,
    override_other_import_cost_total_usd: input.overrides.otherImportCostTotalUsd ?? 0,
    override_other_import_cost_note: input.overrides.otherImportCostNote?.trim() || null,
    override_loading_efficiency_pct: isOcean ? input.overrides.loadingEfficiencyPct ?? null : existingRecord?.overrides.loadingEfficiencyPct ?? null,
    override_letusto_target_margin_pct: input.overrides.letustoTargetMarginPct ?? null,
    override_retailer_target_margin_pct: input.overrides.retailerTargetMarginPct ?? null,
    calculated_landed_cost_usd: input.simulatedLandedCostUsd,
    calculated_snapshot: {
      ...input.calculationResult,
      purpose: "ESTIMATED_CATALOG",
    },
    settings_version_used: settings.version,
    inputs_fingerprint: fingerprint,
    source_simulation_id: input.sourceSimulationId ?? null,
    updated_by: session.userId,
    updated_by_name: editorName,
    updated_at: now,
  };

  if (!isOcean) {
    payload.manual_landed_cost_usd = input.simulatedLandedCostUsd;
    payload.manual_source = "SAVED_SIMULATION";
    payload.manual_reason =
      input.note?.trim() ||
      `Applied from Pricing Simulator (${input.shippingMethod}, Qty ${input.calculationResult.breakdown?.importQuantity ?? "-"})`;
    payload.manual_updated_by = session.userId;
    payload.manual_updated_by_name = editorName;
    payload.manual_updated_at = now;
  }

  const { error: upsertErr } = await admin
    .from("product_landed_cost_estimates")
    .upsert(payload, { onConflict: "product_id" });

  if (upsertErr) {
    return { success: false, error: `카탈로그 적용 실패: ${upsertErr.message}` };
  }

  revalidatePath(`/admin/products/${input.productId}`);
  revalidatePath("/admin/products/pricing-profitability");
  return { success: true };
}

// ============================================================================
// 2. SECTION 11: SEND TO TRADING REVIEW (Creates/Updates Review Candidate ONLY)
// ============================================================================
export interface SendToTradingReviewInput {
  productId: string;
  sourceType: "PRICING_SIMULATOR_SNAPSHOT" | "CATALOG_AUTO_ESTIMATE" | "CATALOG_MANUAL_ESTIMATE";
  sourceCalculationId?: string | null;
  calculationResult: LandedCostCalculationResult;
  proposedLandedCostUsd: number;
  notes?: string | null;
}

/**
 * Creates a PENDING_REVIEW candidate in `trading_landed_cost_candidates`.
 * NEVER auto-creates a Trading Product and NEVER confirms or overwrites operational cost.
 */
export async function sendSimulationToTradingReviewAction(
  input: SendToTradingReviewInput
): Promise<{
  success: boolean;
  candidateId?: string;
  productIsTrading?: boolean;
  error?: string;
}> {
  const session = await verifyAdminSession();
  const { editorName } = await verifyCostWriteAuthorization(session.userId);

  if (!input.productId) {
    return { success: false, error: "연결된 상품(Product)을 먼저 선택해 주세요." };
  }
  if (!Number.isFinite(input.proposedLandedCostUsd) || input.proposedLandedCostUsd <= 0) {
    return { success: false, error: "유효한 예상 Landed Cost($0 초과)가 필요합니다." };
  }

  const admin = createAdminClient();
  const { data: prod, error: prodErr } = await admin
    .from("products")
    .select("id, name, trading_status, selection_status")
    .eq("id", input.productId)
    .maybeSingle();

  if (prodErr || !prod) {
    return { success: false, error: "대상 상품을 찾을 수 없습니다." };
  }

  const now = new Date().toISOString();
  const candidatePayload: OperationalCostCandidatePayload = {
    contractVersion: LANDED_COST_CONTRACT_VERSION,
    productId: input.productId,
    candidateSource: input.sourceType,
    candidateLandedCostUsd: input.proposedLandedCostUsd,
    shippingMethod: input.calculationResult.shippingMethod,
    containerType: input.calculationResult.resolvedInputs.containerType?.value ?? null,
    importQuantity: input.calculationResult.breakdown?.importQuantity ?? input.calculationResult.resolvedInputs.importQuantity.value ?? null,
    dutyRatePct: input.calculationResult.resolvedInputs.dutyRatePct.value ?? null,
    settingsVersion: input.calculationResult.settingsVersion,
    sourceReferenceId: input.sourceCalculationId ?? null,
    assumptions: input.calculationResult.assumptions,
    proposedAt: now,
    proposedBy: editorName,
  };

  // Mark previous PENDING_REVIEW candidates for the same product as SUPERSEDED
  await admin
    .from("trading_landed_cost_candidates")
    .update({ status: "SUPERSEDED" })
    .eq("product_id", input.productId)
    .eq("status", "PENDING_REVIEW");

  const { data: inserted, error: insErr } = await admin
    .from("trading_landed_cost_candidates")
    .insert({
      product_id: input.productId,
      source_type: input.sourceType,
      source_calculation_id: input.sourceCalculationId ?? null,
      shipping_method: input.calculationResult.shippingMethod,
      container_type: input.calculationResult.resolvedInputs.containerType?.value ?? null,
      import_quantity:
        input.calculationResult.breakdown?.importQuantity ??
        input.calculationResult.resolvedInputs.importQuantity.value ??
        null,
      proposed_landed_cost_usd: input.proposedLandedCostUsd,
      snapshot: {
        ...input.calculationResult,
        candidatePayload,
      },
      settings_version: input.calculationResult.settingsVersion,
      status: "PENDING_REVIEW",
      notes: input.notes?.trim() || null,
      created_by: session.userId,
      created_by_name: editorName,
    })
    .select("id")
    .single();

  if (insErr) {
    return {
      success: false,
      error:
        insErr.code === "42P01"
          ? "DB 마이그레이션(0207_ksn_landed_cost_v1_trading_simulator.sql)이 아직 적용되지 않았습니다."
          : `Trading 검토 후보 등록 실패: ${insErr.message}`,
    };
  }

  const productIsTrading =
    prod.selection_status === "SELECTED" ||
    prod.trading_status === "active" ||
    prod.trading_status === "inactive" ||
    prod.trading_status === "historical";

  revalidatePath(`/admin/products/trading/${input.productId}`);
  revalidatePath(`/admin/products/${input.productId}`);
  return {
    success: true,
    candidateId: inserted.id,
    productIsTrading,
  };
}

// ============================================================================
// 3. SECTIONS 12, 13, 16, 18: TRADING LANDED COST MANAGEMENT LOADER
// ============================================================================
export interface TradingLandedCostManagementData {
  tableReady: boolean;
  globalSettings: GlobalImportCostSettings;
  productFobUsd: number | null;
  productLogistics: ProductLogisticsInput;
  catalogEstimateRecord: ProductLandedCostEstimateRecord | null;
  catalogResolved: {
    costUsd: number | null;
    mode: "AUTO" | "MANUAL" | "LEGACY_MANUAL" | "UNAVAILABLE";
    label: string;
  };
  liveAutoEstimate: LandedCostCalculationResult;
  effectiveOperational: EffectiveOperationalCostResolution;
  pendingCandidate: TradingCostCandidateRecord | null;
  recentCandidates: TradingCostCandidateRecord[];
  recentSimulations: Array<{
    id: string;
    name: string;
    shippingMethod: ShippingMethodId;
    containerType: ContainerType | null;
    importQuantity: number | null;
    landedCostPerUnit: number | null;
    createdAt: string;
    snapshot: LandedCostCalculationResult | null;
  }>;
  targetMargins: {
    letustoTargetMarginPct: number;
    retailerTargetMarginPct: number;
  };
  currentPricing: {
    wholesaleUsd: number | null;
    promoWholesaleUsd: number | null;
    hasActivePromo: boolean;
    mapUsd: number | null;
    srpUsd: number | null;
  };
  recommendedFromEffective: TargetMarginPricingResult;
  confirmationHistory: Array<{
    id: string;
    timestamp: string;
    actor: string;
    source: string;
    previousCostUsd: number | null;
    newCostUsd: number | null;
    reason: string | null;
    warnings: string[];
  }>;
}

function mapCandidateRow(row: any): TradingCostCandidateRecord {
  return {
    id: row.id,
    productId: row.product_id,
    sourceType: row.source_type,
    sourceCalculationId: row.source_calculation_id || null,
    shippingMethod: row.shipping_method,
    containerType: row.container_type || null,
    importQuantity: row.import_quantity !== null && row.import_quantity !== undefined ? Number(row.import_quantity) : null,
    proposedLandedCostUsd: Number(row.proposed_landed_cost_usd),
    snapshot: row.snapshot || {},
    settingsVersion: row.settings_version !== null && row.settings_version !== undefined ? Number(row.settings_version) : null,
    inputsFingerprint: row.inputs_fingerprint || null,
    status: row.status,
    notes: row.notes || null,
    createdBy: row.created_by || null,
    createdByName: row.created_by_name || null,
    createdAt: row.created_at,
    reviewedBy: row.reviewed_by || null,
    reviewedByName: row.reviewed_by_name || null,
    reviewedAt: row.reviewed_at || null,
  };
}

export async function getTradingLandedCostManagementDataAction(
  productId: string
): Promise<TradingLandedCostManagementData | null> {
  await verifyAdminSession();
  const admin = createAdminClient();

  const { data: product, error: prodErr } = await admin
    .from("products")
    .select("*")
    .eq("id", productId)
    .maybeSingle();

  if (prodErr || !product) return null;

  const [settingsRes, curationRes, costSummary] = await Promise.all([
    getGlobalImportCostSettingsAction(),
    admin.from("product_curations").select("landed_cost").eq("product_id", productId).maybeSingle(),
    getProductCostSummary(productId),
  ]);

  const legacyCurationCost =
    curationRes.data?.landed_cost !== null && curationRes.data?.landed_cost !== undefined
      ? Number(curationRes.data.landed_cost)
      : null;

  const catalogRes = await getProductLandedCostEstimateAction(productId, legacyCurationCost);

  // Fetch candidates (graceful fallback if 0207 migration is pending)
  let candidatesTableReady = true;
  let recentCandidates: TradingCostCandidateRecord[] = [];
  const { data: candRows, error: candErr } = await admin
    .from("trading_landed_cost_candidates")
    .select("*")
    .eq("product_id", productId)
    .order("created_at", { ascending: false })
    .limit(10);

  if (candErr) {
    if (candErr.code === "42P01" || candErr.message?.includes("does not exist")) {
      candidatesTableReady = false;
    }
  } else {
    recentCandidates = (candRows || []).map(mapCandidateRow);
  }

  // Fetch recent saved pricing simulations for this product
  const { data: simRows } = await admin
    .from("pricing_calculations")
    .select("id, name, shipping_method, container_type, import_quantity, landed_cost_per_unit, created_at, landed_cost_v1_snapshot")
    .eq("product_id", productId)
    .order("created_at", { ascending: false })
    .limit(10);

  const recentSimulations = (simRows || [])
    .filter((s: any) => s.landed_cost_per_unit !== null && Number(s.landed_cost_per_unit) > 0)
    .map((s: any) => ({
      id: s.id,
      name: s.name,
      shippingMethod: (s.shipping_method || "EXPRESS_TWODAY") as ShippingMethodId,
      containerType: (s.container_type || null) as ContainerType | null,
      importQuantity: s.import_quantity !== null ? Number(s.import_quantity) : null,
      landedCostPerUnit: s.landed_cost_per_unit !== null ? Number(s.landed_cost_per_unit) : null,
      createdAt: s.created_at,
      snapshot: (s.landed_cost_v1_snapshot || null) as LandedCostCalculationResult | null,
    }));

  const fobUsd =
    product.price_usd_fob !== null && product.price_usd_fob !== undefined && Number(product.price_usd_fob) > 0
      ? Number(product.price_usd_fob)
      : null;
  const logistics = extractProductLogistics(product);
  const globalSettings = settingsRes.settings;
  const overrides = catalogRes.record?.overrides || {};

  const liveAutoEstimate = calculateOceanFclLandedCost({
    fobUnitCostUsd: fobUsd,
    logistics,
    globalSettings,
    productOverrides: overrides,
    purpose: "ESTIMATED_CATALOG",
  });

  const currentRelevanceFingerprint = computeOperationalCostRelevanceFingerprint({
    fobUnitCostUsd: fobUsd,
    logistics,
    globalSettings,
    productOverrides: overrides,
  });

  const priceAddInfo = (product.price_additional_info as any) || {};
  const tradingOverrides = priceAddInfo.trading_overrides || {};
  const rawOverrideCost =
    product.override_landed_cost !== undefined && product.override_landed_cost !== null
      ? Number(product.override_landed_cost)
      : tradingOverrides.override_landed_cost !== undefined && tradingOverrides.override_landed_cost !== null
      ? Number(tradingOverrides.override_landed_cost)
      : null;

  const effectiveOperational = resolveTradingEffectiveCostState({
    overrideLandedCost: rawOverrideCost,
    overrideReason: product.override_landed_cost_reason || tradingOverrides.override_landed_cost_reason || null,
    overrideUpdatedAt: product.override_landed_cost_updated_at || tradingOverrides.override_landed_cost_updated_at || null,
    baseInboundLandedCost: costSummary?.latestLandedCost ?? null,
    confirmedSource: product.confirmed_landed_cost_source || null,
    confirmedAt: product.confirmed_landed_cost_at || null,
    confirmedByName: product.confirmed_landed_cost_by_name || null,
    confirmedFingerprint: product.confirmed_landed_cost_fingerprint || null,
    confirmedSettingsVersion:
      product.confirmed_landed_cost_settings_version !== undefined && product.confirmed_landed_cost_settings_version !== null
        ? Number(product.confirmed_landed_cost_settings_version)
        : null,
    confirmedSnapshot: (product.confirmed_landed_cost_snapshot || null) as LandedCostCalculationResult | null,
    currentRelevanceFingerprint,
    liveAutoEstimate,
  });

  const resolvedMargins = resolveEffectiveTargetMargins(globalSettings, overrides);
  const targetMargins = {
    letustoTargetMarginPct: resolvedMargins.letustoTargetMarginPct.value,
    retailerTargetMarginPct: resolvedMargins.retailerTargetMarginPct.value,
  };
  const pricing = resolveProductPricing(product);

  const recommendedFromEffective = calculateTargetMarginPricing({
    landedCostPerUnitUsd: effectiveOperational.effectiveCostUsd,
    letustoTargetMarginPct: targetMargins.letustoTargetMarginPct,
    retailerTargetMarginPct: targetMargins.retailerTargetMarginPct,
    existingWholesaleUsd: pricing.wholesalePrice,
    existingSrpUsd: pricing.retailPrice,
  });

  // Fetch prior operational cost confirmations / overrides for inline audit history
  const { data: histRows } = await admin
    .from("trading_product_history")
    .select("id, change_type, before_value, after_value, reason, created_at, creator:profiles!created_by(full_name:display_name)")
    .eq("product_id", productId)
    .in("change_type", ["COST_CONFIRMATION", "COST_OVERRIDE"])
    .order("created_at", { ascending: false })
    .limit(15);

  const rawHist =
    histRows && histRows.length > 0
      ? histRows
      : (Array.isArray(priceAddInfo.trading_history) ? priceAddInfo.trading_history : []).filter((h: any) =>
          ["COST_CONFIRMATION", "COST_OVERRIDE"].includes(h?.change_type)
        );

  const confirmationHistory = rawHist.map((h: any) => {
    const before = h.before_value || {};
    const after = h.after_value || {};
    const prevRaw = before.effective_landed_cost ?? before.override_landed_cost ?? null;
    const newRaw = after.effective_landed_cost ?? after.override_landed_cost ?? null;
    const creatorObj = Array.isArray(h.creator) ? h.creator[0] : h.creator;
    return {
      id: String(h.id),
      timestamp: String(h.created_at),
      actor: String(after.confirmed_by_name || creatorObj?.full_name || "Admin"),
      source: String(after.confirmed_landed_cost_source || (h.change_type === "COST_OVERRIDE" ? "LEGACY_OVERRIDE" : "CONFIRMED")),
      previousCostUsd: prevRaw !== null && Number.isFinite(Number(prevRaw)) && Number(prevRaw) > 0 ? Number(prevRaw) : null,
      newCostUsd: newRaw !== null && Number.isFinite(Number(newRaw)) && Number(newRaw) > 0 ? Number(newRaw) : null,
      reason: h.reason ? String(h.reason) : after.reason ? String(after.reason) : null,
      warnings: Array.isArray(after.warnings) ? after.warnings.map(String) : [],
    };
  });

  return {
    tableReady: settingsRes.tableReady && catalogRes.tableReady && candidatesTableReady,
    globalSettings,
    productFobUsd: fobUsd,
    productLogistics: logistics,
    catalogEstimateRecord: catalogRes.record,
    catalogResolved: resolveCatalogEstimateCost(catalogRes.record, catalogRes.legacyManualCostUsd),
    liveAutoEstimate,
    effectiveOperational,
    pendingCandidate: recentCandidates.find((c) => c.status === "PENDING_REVIEW") || null,
    recentCandidates,
    recentSimulations,
    targetMargins,
    currentPricing: {
      wholesaleUsd: pricing.baseWholesalePrice,
      promoWholesaleUsd: pricing.promoWholesalePrice,
      hasActivePromo: pricing.hasActivePromo,
      mapUsd: pricing.mapPrice,
      srpUsd: pricing.retailPrice,
    },
    recommendedFromEffective,
    confirmationHistory,
  };
}

// ============================================================================
// 4. SECTIONS 14, 15, 17, 19: EXPLICIT OPERATIONAL COST CONFIRMATION
// ============================================================================
export interface ConfirmTradingOperationalCostInput {
  productId: string;
  method: OperationalConfirmationMethod;
  /** Optional staff confirmation reason (KSN-LC-002-R2: never required, always audited when provided). */
  reason?: string | null;
  /** Optimistic concurrency guard — prevents stale/duplicate confirmations */
  expectedPreviousEffectiveCostUsd?: number | null;
  /** For MANUAL_OPERATIONAL */
  manualCostUsd?: number | null;
  /** For SAVED_SIMULATION */
  candidateId?: string | null;
  simulationId?: string | null;
  /** For UPDATED_RECALCULATION */
  recalcOverrides?: {
    shippingMethod: ShippingMethodId;
    containerType?: ContainerType;
    importQuantity?: number | null;
    dutyRatePct?: number | null;
    logisticsCostUsd?: number | null;
    otherImportCostTotalUsd?: number | null;
    expressShippingTotalUsd?: number | null;
    allowMultiContainer?: boolean;
  };
}

/**
 * Authoritative server-side Operational Cost Confirmation for Trading Products.
 * - Updates `products.override_landed_cost` + confirmation metadata + `trading_product_history`
 * - NEVER modifies `trading_wholesale_price`, `trading_map_price`, `trading_srp_price`, promo prices, or historical orders!
 */
export async function confirmTradingOperationalLandedCostAction(
  input: ConfirmTradingOperationalCostInput
): Promise<{
  success: boolean;
  confirmedCostUsd?: number;
  error?: string;
}> {
  const session = await verifyAdminSession();
  const { editorName } = await verifyCostWriteAuthorization(session.userId);

  // KSN-LC-002-R2: Confirmation reason is optional; always trim or store null.
  const reason = input.reason && input.reason.trim().length > 0 ? input.reason.trim() : null;

  const admin = createAdminClient();
  const { data: prod, error: prodErr } = await admin
    .from("products")
    .select("*")
    .eq("id", input.productId)
    .maybeSingle();

  if (prodErr || !prod) {
    return { success: false, error: "대상 상품을 찾을 수 없습니다." };
  }

  const priceAddInfo = (prod.price_additional_info as any) || {};
  const currentOverrides = priceAddInfo.trading_overrides || {};
  const currentHistory = Array.isArray(priceAddInfo.trading_history) ? priceAddInfo.trading_history : [];

  const costSummary = await getProductCostSummary(input.productId);
  const prevOverride =
    prod.override_landed_cost !== undefined && prod.override_landed_cost !== null
      ? Number(prod.override_landed_cost)
      : currentOverrides.override_landed_cost !== undefined && currentOverrides.override_landed_cost !== null
      ? Number(currentOverrides.override_landed_cost)
      : null;
  const prevBase = costSummary?.latestLandedCost && costSummary.latestLandedCost > 0 ? costSummary.latestLandedCost : null;
  const prevEffective = prevOverride !== null && prevOverride > 0 ? prevOverride : prevBase;

  // Optimistic concurrency check to prevent stale or conflicting confirmations
  if (
    input.expectedPreviousEffectiveCostUsd !== undefined &&
    input.expectedPreviousEffectiveCostUsd !== null &&
    prevEffective !== null &&
    Math.abs(prevEffective - input.expectedPreviousEffectiveCostUsd) > 0.005
  ) {
    return {
      success: false,
      error: `다른 사용자가 이미 운영 원가를 $${prevEffective.toFixed(2)}(으)로 변경했습니다. 페이지를 새로고침 후 다시 확인해 주세요.`,
    };
  }

  const { settings: globalSettings } = await getGlobalImportCostSettingsAction();
  const { record: catalogRecord } = await getProductLandedCostEstimateAction(input.productId);
  const fobUsd = prod.price_usd_fob !== null && prod.price_usd_fob !== undefined ? Number(prod.price_usd_fob) : null;
  const logistics = extractProductLogistics(prod);

  let confirmedCostUsd: number | null = null;
  let snapshot: LandedCostCalculationResult | Record<string, any> | null = null;
  let usedCandidateId: string | null = null;
  let settingsVersionUsed: number | null = globalSettings.version;
  let recordedWarnings: string[] = [];

  if (input.method === "CATALOG_ESTIMATE") {
    if (catalogRecord?.estimationMode === "MANUAL" && catalogRecord.manualLandedCostUsd && catalogRecord.manualLandedCostUsd > 0) {
      confirmedCostUsd = catalogRecord.manualLandedCostUsd;
      snapshot = catalogRecord.calculatedSnapshot || {
        source: "CATALOG_MANUAL_ESTIMATE",
        manualReason: catalogRecord.manualReason,
      };
    } else {
      const calc = calculateOceanFclLandedCost({
        fobUnitCostUsd: fobUsd,
        logistics,
        globalSettings,
        productOverrides: catalogRecord?.overrides || {},
        purpose: "CONFIRMED_OPERATIONAL",
      });
      // KSN-LC-002-R2 Owner Decision: CBM-based estimates (including provisional volume-only with weight/payload warnings)
      // can be explicitly confirmed while recording non-blocking warnings & assumptions.
      const effectiveBreakdown = calc.breakdown ?? calc.provisionalBreakdown;
      if (!effectiveBreakdown || !Number.isFinite(effectiveBreakdown.landedCostPerUnitUsd) || effectiveBreakdown.landedCostPerUnitUsd <= 0) {
        return {
          success: false,
          error: `카탈로그 자동 계산을 확정할 수 없습니다: ${calc.issues.map((i) => i.message).join(" / ")}`,
        };
      }
      confirmedCostUsd = effectiveBreakdown.landedCostPerUnitUsd;
      recordedWarnings = calc.issues.map((i) => `[${i.code}] ${i.message}`);
      snapshot = {
        ...calc,
        confirmedWithProvisionalWarnings: Boolean(calc.isProvisional),
      };
    }
  } else if (input.method === "SAVED_SIMULATION") {
    if (input.candidateId) {
      const { data: cand } = await admin
        .from("trading_landed_cost_candidates")
        .select("*")
        .eq("id", input.candidateId)
        .eq("product_id", input.productId)
        .maybeSingle();
      if (!cand) {
        return { success: false, error: "선택한 검토 후보를 찾을 수 없습니다." };
      }
      confirmedCostUsd = Number(cand.proposed_landed_cost_usd);
      snapshot = cand.snapshot;
      settingsVersionUsed = cand.settings_version ?? globalSettings.version;
      usedCandidateId = cand.id;
      if (Array.isArray(cand.snapshot?.issues)) {
        recordedWarnings = cand.snapshot.issues.map((i: any) => `[${i.code}] ${i.message}`);
      }
    } else if (input.simulationId) {
      const { data: sim } = await admin
        .from("pricing_calculations")
        .select("id, name, landed_cost_per_unit, landed_cost_v1_snapshot, settings_version_used")
        .eq("id", input.simulationId)
        .eq("product_id", input.productId)
        .maybeSingle();
      if (!sim || !sim.landed_cost_per_unit || Number(sim.landed_cost_per_unit) <= 0) {
        return { success: false, error: "선택한 저장 시뮬레이션이 유효하지 않습니다." };
      }
      confirmedCostUsd = Number(sim.landed_cost_per_unit);
      snapshot = sim.landed_cost_v1_snapshot || { sourceCalculationId: sim.id, name: sim.name };
      settingsVersionUsed = sim.settings_version_used ?? globalSettings.version;
    } else {
      return { success: false, error: "확정할 검토 후보 또는 저장 시뮬레이션을 선택해 주세요." };
    }
  } else if (input.method === "UPDATED_RECALCULATION") {
    const ov = input.recalcOverrides;
    if (!ov) {
      return { success: false, error: "재계산 조건이 전달되지 않았습니다." };
    }
    if (ov.shippingMethod === "OCEAN_FCL") {
      const calc = calculateOceanFclLandedCost({
        fobUnitCostUsd: fobUsd,
        logistics,
        globalSettings,
        productOverrides: catalogRecord?.overrides || {},
        scenarioOverrides: {
          containerType: ov.containerType ?? null,
          importQuantity: ov.importQuantity ?? null,
          dutyRatePct: ov.dutyRatePct ?? null,
          logisticsCostUsd: ov.logisticsCostUsd ?? null,
          otherImportCostTotalUsd: ov.otherImportCostTotalUsd ?? 0,
        },
        allowMultiContainer: Boolean(ov.allowMultiContainer),
        purpose: "CONFIRMED_OPERATIONAL",
      });
      const effectiveBreakdown = calc.breakdown ?? calc.provisionalBreakdown;
      if (!effectiveBreakdown || !Number.isFinite(effectiveBreakdown.landedCostPerUnitUsd) || effectiveBreakdown.landedCostPerUnitUsd <= 0) {
        return {
          success: false,
          error: `재계산 검증 실패: ${calc.issues.map((i) => i.message).join(" / ")}`,
        };
      }
      confirmedCostUsd = effectiveBreakdown.landedCostPerUnitUsd;
      recordedWarnings = calc.issues.map((i) => `[${i.code}] ${i.message}`);
      snapshot = {
        ...calc,
        confirmedWithProvisionalWarnings: Boolean(calc.isProvisional),
      };
    } else {
      const calc = calculateExpressLandedCost({
        fobUnitCostUsd: fobUsd,
        importQuantity: ov.importQuantity || 1000,
        expressShippingTotalUsd: ov.expressShippingTotalUsd,
        shippingQuoteSource: "MANUAL_ESTIMATE",
        globalSettings,
        dutyRatePctOverride: ov.dutyRatePct ?? null,
        otherImportCostTotalUsd: ov.otherImportCostTotalUsd ?? 0,
        purpose: "CONFIRMED_OPERATIONAL",
      });
      if (!calc.isReady || !calc.breakdown) {
        return {
          success: false,
          error: `Express 재계산 검증 실패: ${calc.issues.map((i) => i.message).join(" / ")}`,
        };
      }
      confirmedCostUsd = calc.breakdown.landedCostPerUnitUsd;
      recordedWarnings = calc.issues.map((i) => `[${i.code}] ${i.message}`);
      snapshot = calc;
    }
  } else if (input.method === "MANUAL_OPERATIONAL") {
    if (
      typeof input.manualCostUsd !== "number" ||
      !Number.isFinite(input.manualCostUsd) ||
      input.manualCostUsd <= 0
    ) {
      return { success: false, error: "수동 운영 수입원가는 $0보다 큰 유효한 금액이어야 합니다." };
    }
    confirmedCostUsd = Number(input.manualCostUsd.toFixed(4));
    snapshot = {
      source: "MANUAL_OPERATIONAL",
      manualCostUsd: confirmedCostUsd,
      reason,
      note: "Operational cost confirmation (not actual invoiced or accounting landed cost).",
    };
  }

  if (confirmedCostUsd === null || !Number.isFinite(confirmedCostUsd) || confirmedCostUsd <= 0) {
    return { success: false, error: "확정할 유효한 수입원가를 산출하지 못했습니다." };
  }

  const now = new Date().toISOString();
  const relevanceFingerprint = computeOperationalCostRelevanceFingerprint({
    fobUnitCostUsd: fobUsd,
    logistics,
    globalSettings,
    productOverrides: catalogRecord?.overrides || {},
  });

  const deltaUsd = prevEffective !== null ? Number((confirmedCostUsd - prevEffective).toFixed(4)) : null;
  const deltaPct =
    prevEffective !== null && prevEffective > 0
      ? Number((((confirmedCostUsd - prevEffective) / prevEffective) * 100).toFixed(2))
      : null;

  const beforeVal = {
    override_landed_cost: prevOverride,
    effective_landed_cost: prevEffective,
    confirmed_landed_cost_source: prod.confirmed_landed_cost_source || null,
  };
  const afterVal = {
    override_landed_cost: confirmedCostUsd,
    effective_landed_cost: confirmedCostUsd,
    confirmed_landed_cost_source: input.method,
    delta_usd: deltaUsd,
    delta_pct: deltaPct,
    confirmed_by_name: editorName,
    confirmed_at: now,
    reason,
    warnings: recordedWarnings,
    selling_prices_preserved: true,
  };

  const historyEntry = {
    id: crypto.randomUUID(),
    product_id: input.productId,
    change_type: "COST_CONFIRMATION",
    field_name: "override_landed_cost",
    before_value: beforeVal,
    after_value: afterVal,
    reason,
    created_by: session.userId,
    created_at: now,
  };

  const updatedOverrides = {
    ...currentOverrides,
    override_landed_cost: confirmedCostUsd,
    override_landed_cost_reason: reason,
    override_landed_cost_updated_at: now,
    override_landed_cost_updated_by: session.userId,
    confirmed_landed_cost_source: input.method,
    confirmed_landed_cost_at: now,
    confirmed_landed_cost_by_name: editorName,
  };

  const updatedPriceAddInfo = {
    ...priceAddInfo,
    trading_overrides: updatedOverrides,
    trading_history: [historyEntry, ...currentHistory],
  };

  // CRITICAL SELLING PRICE PROTECTION: Only touch landed cost & confirmation metadata. NEVER touch wholesale/MAP/SRP/promo!
  const updatePayload: Record<string, any> = {
    override_landed_cost: confirmedCostUsd,
    override_landed_cost_reason: reason,
    override_landed_cost_updated_at: now,
    override_landed_cost_updated_by: session.userId,
    confirmed_landed_cost_source: input.method,
    confirmed_landed_cost_snapshot: snapshot,
    confirmed_landed_cost_fingerprint: relevanceFingerprint,
    confirmed_landed_cost_settings_version: settingsVersionUsed,
    confirmed_landed_cost_at: now,
    confirmed_landed_cost_by: session.userId,
    confirmed_landed_cost_by_name: editorName,
    confirmed_landed_cost_candidate_id: usedCandidateId,
    price_additional_info: updatedPriceAddInfo,
  };

  const { error: updateErr } = await admin.from("products").update(updatePayload).eq("id", input.productId);
  if (updateErr) {
    return {
      success: false,
      error:
        updateErr.code === "42703"
          ? "DB 마이그레이션(0207_ksn_landed_cost_v1_trading_simulator.sql)이 아직 적용되지 않았습니다."
          : `운영 원가 확정 저장 실패: ${updateErr.message}`,
    };
  }

  // Mark accepted candidate as CONFIRMED
  if (usedCandidateId) {
    await admin
      .from("trading_landed_cost_candidates")
      .update({
        status: "CONFIRMED",
        reviewed_by: session.userId,
        reviewed_by_name: editorName,
        reviewed_at: now,
      })
      .eq("id", usedCandidateId);
  }

  // Record in trading_product_history table
  try {
    await admin.from("trading_product_history").insert({
      product_id: input.productId,
      change_type: "COST_CONFIRMATION",
      field_name: "override_landed_cost",
      before_value: beforeVal,
      after_value: afterVal,
      reason,
      created_by: session.userId,
    });
  } catch {
    // Fallback already persisted in price_additional_info.trading_history
  }

  try {
    revalidateAllProductPaths(input.productId);
  } catch {
    revalidatePath(`/admin/products/trading/${input.productId}`);
  }

  return { success: true, confirmedCostUsd };
}

export async function dismissTradingCostCandidateAction(
  productId: string,
  candidateId: string
): Promise<{ success: boolean; error?: string }> {
  const session = await verifyAdminSession();
  const { editorName } = await verifyCostWriteAuthorization(session.userId);
  const admin = createAdminClient();

  const { error } = await admin
    .from("trading_landed_cost_candidates")
    .update({
      status: "DISMISSED",
      reviewed_by: session.userId,
      reviewed_by_name: editorName,
      reviewed_at: new Date().toISOString(),
    })
    .eq("id", candidateId)
    .eq("product_id", productId);

  if (error) {
    return { success: false, error: `검토 후보 보류 실패: ${error.message}` };
  }

  revalidatePath(`/admin/products/trading/${productId}`);
  return { success: true };
}
