"use server";

/**
 * KSN-LANDED-COST-V1 (R2) — Shared Canonical Logistics Reader/Editor Server Actions
 * Used by Catalog (Agent 1) and Trading Product Operations / Pricing Simulator (Agent 2).
 * Enforces Admin authorization, server-side dimension->CBM consistency, and optimistic concurrency.
 */

import { revalidatePath } from "next/cache";
import { verifyAdminSession } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { computeCartonCbmFromDimensions } from "./logistics-validator";
import {
  resolveCanonicalProductLogistics,
  type CanonicalLogisticsSnapshot,
} from "./canonical-logistics";

const PRODUCT_LOGISTICS_SELECT =
  "id, item_width, item_depth, item_height, item_weight, package_width, package_depth, package_height, package_weight, carton_pack_qty, carton_width, carton_depth, carton_height, carton_weight, carton_cbm, price_additional_info, updated_at";

export async function getCanonicalProductLogisticsAction(productId: string): Promise<{
  success: boolean;
  data?: CanonicalLogisticsSnapshot;
  error?: string;
}> {
  await verifyAdminSession();
  const admin = createAdminClient();
  const { data, error } = await admin
    .from("products")
    .select(PRODUCT_LOGISTICS_SELECT)
    .eq("id", productId)
    .maybeSingle();

  if (error || !data) {
    return { success: false, error: error?.message || "제품 물류 정보를 찾을 수 없습니다." };
  }
  return { success: true, data: resolveCanonicalProductLogistics(data) };
}

export interface UpdateCanonicalLogisticsInput {
  /** Optimistic concurrency token from last read (products.updated_at). Optional for backward compatibility. */
  expectedUpdatedAt?: string | null;
  packageWeightG?: number | null;
  cartonPackQty?: number | null;
  cartonWidthCm?: number | null;
  cartonDepthCm?: number | null;
  cartonHeightCm?: number | null;
  cartonWeightKg?: number | null;
}

export async function updateCanonicalProductLogisticsAction(
  productId: string,
  input: UpdateCanonicalLogisticsInput
): Promise<{
  success: boolean;
  conflict?: boolean;
  data?: CanonicalLogisticsSnapshot;
  error?: string;
}> {
  await verifyAdminSession();

  // Validate positive finite numbers when provided
  const checkPositiveOrNull = (val: number | null | undefined, label: string): string | null => {
    if (val === undefined || val === null) return null;
    if (!Number.isFinite(val) || val <= 0) return `${label}은(는) 0보다 큰 숫자여야 합니다.`;
    return null;
  };

  for (const [val, label] of [
    [input.packageWeightG, "패키지 중량(g)"],
    [input.cartonPackQty, "카톤 입수량"],
    [input.cartonWidthCm, "카톤 가로(cm)"],
    [input.cartonDepthCm, "카톤 세로(cm)"],
    [input.cartonHeightCm, "카톤 높이(cm)"],
    [input.cartonWeightKg, "카톤 중량(kg)"],
  ] as const) {
    const err = checkPositiveOrNull(val, label);
    if (err) return { success: false, error: err };
  }

  if (input.cartonPackQty !== undefined && input.cartonPackQty !== null && !Number.isInteger(input.cartonPackQty)) {
    return { success: false, error: "카톤 입수량은 정수여야 합니다." };
  }

  const admin = createAdminClient();
  const { data: current, error: fetchErr } = await admin
    .from("products")
    .select(PRODUCT_LOGISTICS_SELECT)
    .eq("id", productId)
    .maybeSingle();

  if (fetchErr || !current) {
    return { success: false, error: fetchErr?.message || "제품을 찾을 수 없습니다." };
  }

  // Optimistic concurrency guard
  if (input.expectedUpdatedAt && current.updated_at && input.expectedUpdatedAt !== current.updated_at) {
    return {
      success: false,
      conflict: true,
      error: "다른 사용자가 물류 정보를 먼저 수정했습니다. 페이지를 새로고침 후 다시 저장해 주세요.",
    };
  }

  const currentMeta = (current.price_additional_info as Record<string, any>) || {};
  const nextOverrides: Record<string, any> = {
    ...(currentMeta.admin_overrides || {}),
  };

  if (input.packageWeightG !== undefined) nextOverrides.package_weight = input.packageWeightG;
  if (input.cartonPackQty !== undefined) nextOverrides.carton_pack_qty = input.cartonPackQty;
  if (input.cartonWidthCm !== undefined) nextOverrides.carton_width = input.cartonWidthCm;
  if (input.cartonDepthCm !== undefined) nextOverrides.carton_depth = input.cartonDepthCm;
  if (input.cartonHeightCm !== undefined) nextOverrides.carton_height = input.cartonHeightCm;
  if (input.cartonWeightKg !== undefined) nextOverrides.carton_weight = input.cartonWeightKg;

  // Derive consistent CBM from effective dimensions (never fabricate when incomplete)
  const effW = nextOverrides.carton_width ?? current.carton_width;
  const effD = nextOverrides.carton_depth ?? current.carton_depth;
  const effH = nextOverrides.carton_height ?? current.carton_height;
  const derivedCbm = computeCartonCbmFromDimensions(
    effW != null ? Number(effW) : null,
    effD != null ? Number(effD) : null,
    effH != null ? Number(effH) : null
  );
  nextOverrides.carton_cbm = derivedCbm !== null ? Number(derivedCbm.toFixed(6)) : null;

  const now = new Date().toISOString();
  const { data: updated, error: updErr } = await admin
    .from("products")
    .update({
      price_additional_info: {
        ...currentMeta,
        admin_overrides: nextOverrides,
      },
      updated_at: now,
    })
    .eq("id", productId)
    .select(PRODUCT_LOGISTICS_SELECT)
    .single();

  if (updErr || !updated) {
    return { success: false, error: updErr?.message || "물류 정보 저장에 실패했습니다." };
  }

  revalidatePath(`/admin/products/${productId}`);
  revalidatePath(`/admin/products/trading/${productId}`);
  return { success: true, data: resolveCanonicalProductLogistics(updated) };
}
