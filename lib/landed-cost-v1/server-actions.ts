"use server";

import { revalidatePath } from "next/cache";
import { verifyAdminSession, getAdminStaffContext } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { DEFAULT_GLOBAL_IMPORT_SETTINGS, DEFAULT_LOGISTICS_COVERAGE_NOTES } from "./constants";
import { calculateOceanFclLandedCost, computeLandedCostInputsFingerprint } from "./engine";
import type {
  ContainerSettingConfig,
  ContainerType,
  DutyEstimationBasis,
  EstimationMode,
  GlobalImportCostSettings,
  ProductLandedCostEstimateRecord,
  ProductLandedCostOverrides,
  ProductLogisticsInput,
  ShippingMethodId,
} from "./types";

function normalizeContainerConfigs(raw: any): Record<ContainerType, ContainerSettingConfig> {
  const base = DEFAULT_GLOBAL_IMPORT_SETTINGS.containers;
  const types: ContainerType[] = ["20FT", "40FT", "40HQ"];
  const out = {} as Record<ContainerType, ContainerSettingConfig>;

  for (const t of types) {
    const src = raw && typeof raw === "object" ? raw[t] || {} : {};
    const parseNullableNum = (v: any): number | null => {
      if (v === null || v === undefined || v === "") return null;
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    };
    const cbm = Number(src.availableCargoCbm);
    const eff = Number(src.loadingEfficiencyPct);
    out[t] = {
      containerType: t,
      totalLogisticsCostUsd: parseNullableNum(src.totalLogisticsCostUsd),
      availableCargoCbm: Number.isFinite(cbm) && cbm > 0 ? cbm : base[t].availableCargoCbm,
      maxPayloadKg: parseNullableNum(src.maxPayloadKg),
      loadingEfficiencyPct: Number.isFinite(eff) && eff > 0 && eff <= 100 ? eff : 100,
      internalDimensionsCm: src.internalDimensionsCm || null,
      notes: src.notes ?? base[t].notes ?? null,
      updatedAt: src.updatedAt ?? null,
      updatedBy: src.updatedBy ?? null,
    };
  }
  return out;
}

function mapSettingsRow(row: any): GlobalImportCostSettings {
  return {
    id: row.id,
    version: Number(row.version) || 1,
    defaultDutyRatePct: Number(row.default_duty_rate_pct ?? 15),
    defaultShippingMethod: (row.default_shipping_method || "OCEAN_FCL") as ShippingMethodId,
    defaultContainerType: (row.default_container_type || "40HQ") as ContainerType,
    dutyEstimationBasis: (row.duty_estimation_basis || "FOB_VALUE") as DutyEstimationBasis,
    currency: "USD",
    letustoTargetMarginPct: Number(row.letusto_target_margin_pct ?? 30),
    retailerTargetMarginPct: Number(row.retailer_target_margin_pct ?? 60),
    containers: normalizeContainerConfigs(row.container_configs),
    logisticsCostCoverageNotes: row.logistics_cost_coverage_notes || DEFAULT_LOGISTICS_COVERAGE_NOTES,
    changeNote: row.change_note || null,
    updatedBy: row.updated_by || null,
    updatedByName: row.updated_by_name || null,
    updatedAt: row.updated_at || null,
  };
}

/**
 * Authoritative retrieval of Global Import Cost & Pricing Settings.
 * Admin-only gated. Gracefully falls back to unconfigured defaults if migration 0206 is pending.
 */
export async function getGlobalImportCostSettingsAction(): Promise<{
  settings: GlobalImportCostSettings;
  tableReady: boolean;
}> {
  await verifyAdminSession();
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("landed_cost_import_settings")
    .select("*")
    .eq("is_active", true)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) {
    // Table may not exist yet before Owner applies migration 0206
    if (error.code === "42P01" || error.message?.includes("does not exist")) {
      return { settings: DEFAULT_GLOBAL_IMPORT_SETTINGS, tableReady: false };
    }
    console.warn("[landed-cost-v1] Failed to load global import settings:", error.message);
    return { settings: DEFAULT_GLOBAL_IMPORT_SETTINGS, tableReady: false };
  }

  if (!data) {
    return { settings: DEFAULT_GLOBAL_IMPORT_SETTINGS, tableReady: true };
  }

  return { settings: mapSettingsRow(data), tableReady: true };
}

export interface UpdateGlobalImportCostSettingsInput {
  defaultDutyRatePct: number;
  defaultShippingMethod: ShippingMethodId;
  defaultContainerType: ContainerType;
  dutyEstimationBasis: DutyEstimationBasis;
  letustoTargetMarginPct: number;
  retailerTargetMarginPct: number;
  containers: Record<ContainerType, ContainerSettingConfig>;
  logisticsCostCoverageNotes?: string;
  changeNote?: string;
}

/**
 * Updates Global Import Cost & Pricing Settings with validation, version bump, and append-only history.
 * Never overwrites confirmed Trading operational costs.
 */
export async function updateGlobalImportCostSettingsAction(
  input: UpdateGlobalImportCostSettingsInput
): Promise<{ success: boolean; settings?: GlobalImportCostSettings; error?: string }> {
  const session = await verifyAdminSession();
  const staff = await getAdminStaffContext();
  const editorName = staff?.name || session.email || "Admin";

  // Server-side validation
  if (!Number.isFinite(input.defaultDutyRatePct) || input.defaultDutyRatePct < 0 || input.defaultDutyRatePct >= 100) {
    return { success: false, error: "기본 예상 관세율은 0% 이상 100% 미만이어야 합니다." };
  }
  if (!Number.isFinite(input.letustoTargetMarginPct) || input.letustoTargetMarginPct < 0 || input.letustoTargetMarginPct >= 100) {
    return { success: false, error: "Letusto 목표 마진은 0% 이상 100% 미만이어야 합니다." };
  }
  if (!Number.isFinite(input.retailerTargetMarginPct) || input.retailerTargetMarginPct < 0 || input.retailerTargetMarginPct >= 100) {
    return { success: false, error: "리테일러 목표 마진은 0% 이상 100% 미만이어야 합니다." };
  }

  const now = new Date().toISOString();
  const normalizedContainers = normalizeContainerConfigs(input.containers);

  for (const type of ["20FT", "40FT", "40HQ"] as ContainerType[]) {
    const c = normalizedContainers[type];
    if (c.totalLogisticsCostUsd !== null && (!Number.isFinite(c.totalLogisticsCostUsd) || c.totalLogisticsCostUsd <= 0)) {
      return { success: false, error: `${type} 물류비는 비워두거나(Not Configured) $0보다 큰 값이어야 합니다.` };
    }
    if (!Number.isFinite(c.availableCargoCbm) || c.availableCargoCbm <= 0) {
      return { success: false, error: `${type} 가용 용적(CBM)은 0보다 커야 합니다.` };
    }
    if (c.maxPayloadKg !== null && (!Number.isFinite(c.maxPayloadKg) || c.maxPayloadKg <= 0)) {
      return { success: false, error: `${type} 최대 적재 중량(kg)은 비워두거나 0보다 큰 값이어야 합니다.` };
    }
    if (!Number.isFinite(c.loadingEfficiencyPct) || c.loadingEfficiencyPct <= 0 || c.loadingEfficiencyPct > 100) {
      return { success: false, error: `${type} 적재 효율은 1%~100% 범위여야 합니다.` };
    }
    c.updatedAt = now;
    c.updatedBy = editorName;
  }

  const admin = createAdminClient();
  const { data: existing, error: fetchErr } = await admin
    .from("landed_cost_import_settings")
    .select("*")
    .eq("is_active", true)
    .order("version", { ascending: false })
    .limit(1)
    .maybeSingle();

  if (fetchErr) {
    return {
      success: false,
      error:
        fetchErr.code === "42P01"
          ? "DB 마이그레이션(0206_ksn_landed_cost_v1_foundation.sql)이 아직 적용되지 않았습니다."
          : `설정 조회 실패: ${fetchErr.message}`,
    };
  }

  const nextVersion = existing ? (Number(existing.version) || 1) + 1 : 1;
  const payload = {
    is_active: true,
    version: nextVersion,
    default_duty_rate_pct: input.defaultDutyRatePct,
    default_shipping_method: input.defaultShippingMethod,
    default_container_type: input.defaultContainerType,
    duty_estimation_basis: input.dutyEstimationBasis,
    currency: "USD",
    letusto_target_margin_pct: input.letustoTargetMarginPct,
    retailer_target_margin_pct: input.retailerTargetMarginPct,
    container_configs: normalizedContainers,
    logistics_cost_coverage_notes: input.logisticsCostCoverageNotes?.trim() || DEFAULT_LOGISTICS_COVERAGE_NOTES,
    change_note: input.changeNote?.trim() || null,
    updated_by: session.userId,
    updated_by_name: editorName,
    updated_at: now,
  };

  let savedRow: any;
  if (existing?.id) {
    const { data, error } = await admin
      .from("landed_cost_import_settings")
      .update(payload)
      .eq("id", existing.id)
      .select("*")
      .single();
    if (error) return { success: false, error: `설정 저장 실패: ${error.message}` };
    savedRow = data;
  } else {
    const { data, error } = await admin
      .from("landed_cost_import_settings")
      .insert(payload)
      .select("*")
      .single();
    if (error) return { success: false, error: `설정 생성 실패: ${error.message}` };
    savedRow = data;
  }

  // Append history snapshot
  await admin.from("landed_cost_import_settings_history").insert({
    settings_id: savedRow.id,
    version: nextVersion,
    snapshot: payload,
    change_note: input.changeNote?.trim() || null,
    changed_by: session.userId,
    changed_by_name: editorName,
  });

  revalidatePath("/admin/products/pricing-profitability");
  revalidatePath("/admin/products");
  return { success: true, settings: mapSettingsRow(savedRow) };
}

export async function getGlobalImportCostSettingsHistoryAction(): Promise<
  Array<{
    id: string;
    version: number;
    changeNote: string | null;
    changedByName: string | null;
    createdAt: string;
    snapshot: any;
  }>
> {
  await verifyAdminSession();
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("landed_cost_import_settings_history")
    .select("id, version, change_note, changed_by_name, created_at, snapshot")
    .order("version", { ascending: false })
    .limit(20);

  if (error || !data) return [];
  return data.map((row: any) => ({
    id: row.id,
    version: row.version,
    changeNote: row.change_note,
    changedByName: row.changed_by_name,
    createdAt: row.created_at,
    snapshot: row.snapshot,
  }));
}

function mapProductEstimateRow(row: any): ProductLandedCostEstimateRecord {
  const numOrNull = (v: any) => (v === null || v === undefined ? null : Number(v));
  return {
    id: row.id,
    productId: row.product_id,
    estimationMode: (row.estimation_mode || "AUTO") as EstimationMode,
    shippingMethod: (row.shipping_method || "OCEAN_FCL") as ShippingMethodId,
    overrides: {
      containerType: (row.override_container_type || null) as ContainerType | null,
      dutyRatePct: numOrNull(row.override_duty_rate_pct),
      logisticsCostUsd: numOrNull(row.override_logistics_cost_usd),
      importQuantity: numOrNull(row.override_import_quantity),
      otherImportCostTotalUsd: numOrNull(row.override_other_import_cost_total_usd) ?? 0,
      otherImportCostNote: row.override_other_import_cost_note || null,
      loadingEfficiencyPct: numOrNull(row.override_loading_efficiency_pct),
      letustoTargetMarginPct: numOrNull(row.override_letusto_target_margin_pct),
      retailerTargetMarginPct: numOrNull(row.override_retailer_target_margin_pct),
    },
    manualLandedCostUsd: numOrNull(row.manual_landed_cost_usd),
    manualReason: row.manual_reason || null,
    manualSource: row.manual_source || null,
    manualUpdatedBy: row.manual_updated_by || null,
    manualUpdatedByName: row.manual_updated_by_name || null,
    manualUpdatedAt: row.manual_updated_at || null,
    calculatedLandedCostUsd: numOrNull(row.calculated_landed_cost_usd),
    calculatedSnapshot: row.calculated_snapshot || null,
    settingsVersionUsed: numOrNull(row.settings_version_used),
    inputsFingerprint: row.inputs_fingerprint || null,
    sourceSimulationId: row.source_simulation_id || null,
    updatedBy: row.updated_by || null,
    updatedByName: row.updated_by_name || null,
    updatedAt: row.updated_at || null,
  };
}

/**
 * Loads a product's saved Catalog Landed Cost estimate record.
 * Preserves legacy positive product_curations.landed_cost values without overwriting them.
 */
export async function getProductLandedCostEstimateAction(
  productId: string,
  legacyCurationLandedCost?: number | null
): Promise<{
  record: ProductLandedCostEstimateRecord | null;
  legacyManualCostUsd: number | null;
  tableReady: boolean;
}> {
  await verifyAdminSession();
  const admin = createAdminClient();

  const { data, error } = await admin
    .from("product_landed_cost_estimates")
    .select("*")
    .eq("product_id", productId)
    .maybeSingle();

  const legacyPositive =
    typeof legacyCurationLandedCost === "number" &&
    Number.isFinite(legacyCurationLandedCost) &&
    legacyCurationLandedCost > 0
      ? legacyCurationLandedCost
      : null;

  if (error) {
    if (error.code === "42P01" || error.message?.includes("does not exist")) {
      return { record: null, legacyManualCostUsd: legacyPositive, tableReady: false };
    }
    return { record: null, legacyManualCostUsd: legacyPositive, tableReady: false };
  }

  if (!data) {
    return { record: null, legacyManualCostUsd: legacyPositive, tableReady: true };
  }

  return {
    record: mapProductEstimateRow(data),
    legacyManualCostUsd: legacyPositive,
    tableReady: true,
  };
}

export interface SaveProductLandedCostEstimateInput {
  estimationMode: EstimationMode;
  shippingMethod?: ShippingMethodId;
  overrides: ProductLandedCostOverrides;
  manualLandedCostUsd?: number | null;
  manualReason?: string | null;
  manualSource?: "MANUAL_ESTIMATE" | "LEGACY_MANUAL" | "SAVED_SIMULATION" | null;
  fobUnitCostUsd: number | null;
  logistics: ProductLogisticsInput;
  /** Explicit user opt-in to sync planning estimate into product_curations.landed_cost (NEVER touches Trading override_landed_cost!) */
  syncToCurationBase?: boolean;
}

/**
 * Authoritative server-side save of Catalog Estimated Landed Cost (Auto or Manual).
 * Re-validates with the shared calculation engine on the server before persisting.
 * NEVER modifies Trading operational costs (products.override_landed_cost) or live selling prices.
 */
export async function saveProductLandedCostEstimateAction(
  productId: string,
  input: SaveProductLandedCostEstimateInput
): Promise<{
  success: boolean;
  record?: ProductLandedCostEstimateRecord;
  error?: string;
}> {
  const session = await verifyAdminSession();
  const staff = await getAdminStaffContext();
  const editorName = staff?.name || session.email || "Admin";
  const now = new Date().toISOString();

  if (input.estimationMode === "MANUAL") {
    if (
      typeof input.manualLandedCostUsd !== "number" ||
      !Number.isFinite(input.manualLandedCostUsd) ||
      input.manualLandedCostUsd <= 0
    ) {
      return { success: false, error: "수동 예상 Landed Cost는 $0보다 큰 유효한 금액이어야 합니다." };
    }
    if (!input.manualReason || !input.manualReason.trim()) {
      return { success: false, error: "수동 예상 원가 입력 시 사유/출처(Reason / Source)를 반드시 입력해 주세요." };
    }
  }

  const { settings } = await getGlobalImportCostSettingsAction();
  const calcResult = calculateOceanFclLandedCost({
    fobUnitCostUsd: input.fobUnitCostUsd,
    logistics: input.logistics,
    globalSettings: settings,
    productOverrides: input.overrides,
    purpose: "ESTIMATED_CATALOG",
  });

  const activeContainerType = input.overrides.containerType || settings.defaultContainerType;
  const activeContainerCfg = settings.containers[activeContainerType] || null;
  const fingerprint = computeLandedCostInputsFingerprint({
    fobUnitCostUsd: input.fobUnitCostUsd,
    logistics: input.logistics,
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

  const admin = createAdminClient();
  const payload = {
    product_id: productId,
    estimation_mode: input.estimationMode,
    shipping_method: input.shippingMethod || "OCEAN_FCL",
    override_container_type: input.overrides.containerType ?? null,
    override_duty_rate_pct: input.overrides.dutyRatePct ?? null,
    override_logistics_cost_usd: input.overrides.logisticsCostUsd ?? null,
    override_import_quantity: input.overrides.importQuantity ?? null,
    override_other_import_cost_total_usd: input.overrides.otherImportCostTotalUsd ?? 0,
    override_other_import_cost_note: input.overrides.otherImportCostNote?.trim() || null,
    override_loading_efficiency_pct: input.overrides.loadingEfficiencyPct ?? null,
    override_letusto_target_margin_pct: input.overrides.letustoTargetMarginPct ?? null,
    override_retailer_target_margin_pct: input.overrides.retailerTargetMarginPct ?? null,
    manual_landed_cost_usd: input.manualLandedCostUsd ?? null,
    manual_reason: input.manualReason?.trim() || null,
    manual_source: input.estimationMode === "MANUAL" ? input.manualSource || "MANUAL_ESTIMATE" : null,
    manual_updated_by: input.estimationMode === "MANUAL" ? session.userId : null,
    manual_updated_by_name: input.estimationMode === "MANUAL" ? editorName : null,
    manual_updated_at: input.estimationMode === "MANUAL" ? now : null,
    calculated_landed_cost_usd: calcResult.isReady ? calcResult.breakdown!.landedCostPerUnitUsd : null,
    calculated_snapshot: calcResult,
    settings_version_used: settings.version,
    inputs_fingerprint: fingerprint,
    updated_by: session.userId,
    updated_by_name: editorName,
    updated_at: now,
  };

  const { data, error } = await admin
    .from("product_landed_cost_estimates")
    .upsert(payload, { onConflict: "product_id" })
    .select("*")
    .single();

  if (error) {
    return {
      success: false,
      error:
        error.code === "42P01"
          ? "DB 마이그레이션(0206_ksn_landed_cost_v1_foundation.sql)이 아직 적용되지 않았습니다."
          : `예상 Landed Cost 저장 실패: ${error.message}`,
    };
  }

  // Optional explicit sync to Catalog Curation Base (NEVER modifies Trading products.override_landed_cost)
  if (input.syncToCurationBase) {
    const effectiveCost =
      input.estimationMode === "MANUAL"
        ? input.manualLandedCostUsd
        : calcResult.isReady
        ? calcResult.breakdown!.landedCostPerUnitUsd
        : null;
    if (effectiveCost !== null && effectiveCost !== undefined && effectiveCost > 0) {
      await admin
        .from("product_curations")
        .upsert(
          {
            product_id: productId,
            landed_cost: Number(effectiveCost.toFixed(2)),
            updated_at: now,
          },
          { onConflict: "product_id" }
        );
    }
  }

  revalidatePath(`/admin/products/${productId}`);
  return { success: true, record: mapProductEstimateRow(data) };
}

/**
 * Resets product-level Landed Cost overrides back to Global Defaults without deleting unrelated product data.
 */
export async function resetProductLandedCostOverridesAction(
  productId: string
): Promise<{ success: boolean; error?: string }> {
  const session = await verifyAdminSession();
  const staff = await getAdminStaffContext();
  const editorName = staff?.name || session.email || "Admin";
  const admin = createAdminClient();

  const { error } = await admin
    .from("product_landed_cost_estimates")
    .update({
      override_container_type: null,
      override_duty_rate_pct: null,
      override_logistics_cost_usd: null,
      override_import_quantity: null,
      override_other_import_cost_total_usd: 0,
      override_other_import_cost_note: null,
      override_loading_efficiency_pct: null,
      override_letusto_target_margin_pct: null,
      override_retailer_target_margin_pct: null,
      updated_by: session.userId,
      updated_by_name: editorName,
      updated_at: new Date().toISOString(),
    })
    .eq("product_id", productId);

  if (error && error.code !== "42P01") {
    return { success: false, error: `오버라이드 초기화 실패: ${error.message}` };
  }

  revalidatePath(`/admin/products/${productId}`);
  return { success: true };
}
