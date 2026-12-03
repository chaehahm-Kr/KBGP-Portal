"use server";

import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { getAdminStaffContext, getCallerAppRole } from "@/lib/auth/dal";
import {
  buildEmptyProductEvaluation,
  formatEvaluationScore,
  isValidEvaluationRecommendation,
  isValidEvaluationRegulatoryStatus,
  roundInternalScore,
  toProductListingEvaluationSummary,
  validateEvaluationSaveInput,
} from "./scoring";
import type {
  EvaluationActionResult,
  EvaluationCategoryScoresMap,
  EvaluationComplianceReference,
  EvaluationItemsMap,
  EvaluationStatus,
  GetProductEvaluationResponse,
  ProductEvaluationRecord,
  ProductListingEvaluationSummary,
  SaveProductEvaluationInput,
  UpdateEvaluationRegulatoryStatusInput,
} from "./types";

interface VerifiedAdminActor {
  staffId: string;
  staffName: string;
  email: string;
}

async function resolveActiveAdminActor(): Promise<
  | { ok: true; actor: VerifiedAdminActor }
  | { ok: false; errorCode: "UNAUTHORIZED" | "FORBIDDEN"; error: string }
> {
  const role = await getCallerAppRole();
  if (!role) {
    return {
      ok: false,
      errorCode: "UNAUTHORIZED",
      error: "어드민 로그인 세션이 필요합니다.",
    };
  }
  if (role !== "admin") {
    return {
      ok: false,
      errorCode: "FORBIDDEN",
      error: "상품 평가 기능은 K·SELECT 어드민만 접근할 수 있습니다.",
    };
  }

  try {
    const staffCtx = await getAdminStaffContext();
    const admin = createAdminClient();
    const { data: staffRow } = await admin
      .from("staff_members")
      .select("id, name, email, status")
      .eq("id", staffCtx.staffId)
      .maybeSingle();

    if (!staffRow || String(staffRow.status || "").toLowerCase() !== "active") {
      return {
        ok: false,
        errorCode: "FORBIDDEN",
        error: "활성 상태의 어드민 계정만 평가를 수행할 수 있습니다.",
      };
    }

    return {
      ok: true,
      actor: {
        staffId: staffRow.id,
        staffName: (staffRow.name && String(staffRow.name).trim()) || staffRow.email || "Admin",
        email: staffRow.email || "",
      },
    };
  } catch {
    return {
      ok: false,
      errorCode: "FORBIDDEN",
      error: "어드민 권한 검증에 실패했습니다.",
    };
  }
}

function mapDbRowToEvaluationRecord(row: Record<string, any>): ProductEvaluationRecord {
  const status: EvaluationStatus =
    row.status === "COMPLETED" || row.status === "IN_PROGRESS" ? row.status : "NOT_EVALUATED";

  const totalScore =
    row.total_score !== null && row.total_score !== undefined
      ? roundInternalScore(Number(row.total_score))
      : null;

  const rawCategories = (row.category_scores || {}) as Partial<EvaluationCategoryScoresMap>;
  const categoryScores: EvaluationCategoryScoresMap = {
    CUSTOMER_FIT: Number(rawCategories.CUSTOMER_FIT ?? 0),
    PRICE_COMPETITIVENESS: Number(rawCategories.PRICE_COMPETITIVENESS ?? 0),
    PRODUCT_DIFFERENTIATION: Number(rawCategories.PRODUCT_DIFFERENTIATION ?? 0),
    SUPPLY_STABILITY: Number(rawCategories.SUPPLY_STABILITY ?? 0),
    OPERATIONAL_FIT: Number(rawCategories.OPERATIONAL_FIT ?? 0),
    US_COMPLIANCE_READINESS: Number(rawCategories.US_COMPLIANCE_READINESS ?? 0),
  };

  return {
    productId: String(row.product_id),
    exists: true,
    status,
    itemScores: (row.item_scores || {}) as EvaluationItemsMap,
    categoryScores,
    totalScore,
    formattedTotalScore: formatEvaluationScore(totalScore),
    completedItemCount: Number(row.completed_item_count ?? 0),
    totalCriteriaCount: 15,
    overallComment: row.overall_comment ?? null,
    recommendation: isValidEvaluationRecommendation(row.recommendation)
      ? row.recommendation
      : null,
    regulatoryStatus: isValidEvaluationRegulatoryStatus(row.regulatory_status)
      ? row.regulatory_status
      : "PENDING",
    regulatoryUpdatedBy: row.regulatory_updated_by ?? null,
    regulatoryUpdatedAt: row.regulatory_updated_at ?? null,
    version: Number(row.version ?? 1),
    lastModifiedBy: row.last_modified_by ?? null,
    lastModifiedByName: row.last_modified_by_name ?? null,
    lastSavedAt: row.last_saved_at ?? null,
    completedAt: row.completed_at ?? null,
    createdAt: row.created_at ?? null,
    updatedAt: row.updated_at ?? null,
  };
}

/**
 * 1. Fetches the current product evaluation plus a read-only KSN-COMPLIANCE-V1 reference summary.
 */
export async function adminGetProductEvaluation(
  productId: string
): Promise<EvaluationActionResult<GetProductEvaluationResponse>> {
  const auth = await resolveActiveAdminActor();
  if (!auth.ok) return auth;

  if (!productId || !productId.trim()) {
    return { ok: false, errorCode: "VALIDATION_ERROR", error: "유효한 상품 ID가 필요합니다." };
  }

  const admin = createAdminClient();
  const [prodRes, evalRes, compRes, facRes] = await Promise.all([
    admin.from("products").select("id").eq("id", productId).maybeSingle(),
    admin.from("product_evaluations").select("*").eq("product_id", productId).maybeSingle(),
    admin
      .from("product_regulatory_compliance")
      .select(
        "us_classification, otc_applicability, mocra_listing_status, otc_listing_status, drug_facts_status, verification_status, import_readiness_status, updated_at"
      )
      .eq("product_id", productId)
      .maybeSingle(),
    admin
      .from("product_manufacturing_facilities")
      .select("id", { count: "exact", head: true })
      .eq("product_id", productId)
      .eq("is_primary", true),
  ]);

  if (prodRes.error) {
    return { ok: false, errorCode: "DATABASE_ERROR", error: prodRes.error.message };
  }
  if (!prodRes.data) {
    return { ok: false, errorCode: "PRODUCT_NOT_FOUND", error: "상품을 찾을 수 없습니다." };
  }
  if (evalRes.error) {
    return { ok: false, errorCode: "DATABASE_ERROR", error: evalRes.error.message };
  }

  const evaluation = evalRes.data
    ? mapDbRowToEvaluationRecord(evalRes.data)
    : buildEmptyProductEvaluation(productId);

  const comp = compRes.data as Record<string, any> | null;
  const complianceReference: EvaluationComplianceReference = comp
    ? {
        exists: true,
        usClassification: comp.us_classification ?? null,
        otcApplicability: comp.otc_applicability ?? null,
        mocraListingStatus: comp.mocra_listing_status ?? null,
        otcListingStatus: comp.otc_listing_status ?? null,
        drugFactsStatus: comp.drug_facts_status ?? null,
        verificationStatus: comp.verification_status ?? null,
        importReadinessStatus: comp.import_readiness_status ?? null,
        primaryFacilityCount: Number(facRes.count ?? 0),
        updatedAt: comp.updated_at ?? null,
      }
    : {
        exists: false,
        usClassification: null,
        otcApplicability: null,
        mocraListingStatus: null,
        otcListingStatus: null,
        drugFactsStatus: null,
        verificationStatus: null,
        importReadinessStatus: null,
        primaryFacilityCount: Number(facRes.count ?? 0),
        updatedAt: null,
      };

  return {
    ok: true,
    data: { evaluation, complianceReference },
  };
}

/**
 * 2. Saves (DRAFT or COMPLETE) the current product evaluation with server-side scoring
 *    and optimistic concurrency protection. Overwrites current row only; never alters
 *    products.selection_status, trading_status, curation, or product_regulatory_compliance.
 */
export async function adminSaveProductEvaluation(
  input: SaveProductEvaluationInput
): Promise<EvaluationActionResult<ProductEvaluationRecord>> {
  const auth = await resolveActiveAdminActor();
  if (!auth.ok) return auth;

  const validated = validateEvaluationSaveInput(input);
  if (!validated.ok) {
    return {
      ok: false,
      errorCode: validated.errorCode,
      error: validated.error,
      missingCriteriaIds: validated.missingCriteriaIds,
      issues: validated.issues,
    };
  }

  const admin = createAdminClient();
  const { data: prod, error: prodErr } = await admin
    .from("products")
    .select("id")
    .eq("id", input.productId)
    .maybeSingle();

  if (prodErr) {
    return { ok: false, errorCode: "DATABASE_ERROR", error: prodErr.message };
  }
  if (!prod) {
    return { ok: false, errorCode: "PRODUCT_NOT_FOUND", error: "상품을 찾을 수 없습니다." };
  }

  const nowIso = new Date().toISOString();
  const expectedVersion =
    input.expectedVersion === null || input.expectedVersion === undefined
      ? 0
      : Number(input.expectedVersion);

  // Fetch current row for conflict check & preserving regulatory fields when not explicitly supplied
  const { data: existing, error: existErr } = await admin
    .from("product_evaluations")
    .select(
      "version, regulatory_status, regulatory_updated_by, regulatory_updated_at, completed_at, last_modified_by_name, last_saved_at"
    )
    .eq("product_id", input.productId)
    .maybeSingle();

  if (existErr) {
    return { ok: false, errorCode: "DATABASE_ERROR", error: existErr.message };
  }

  if (!existing) {
    if (expectedVersion > 0) {
      return {
        ok: false,
        errorCode: "CONFLICT",
        error: "평가 버전 정보가 일치하지 않습니다. 화면을 새로고침한 후 다시 시도해 주세요.",
      };
    }

    const regStatus = validated.regulatoryStatus ?? "PENDING";
    const regChanged = validated.regulatoryStatus !== undefined && validated.regulatoryStatus !== "PENDING";

    const { data: inserted, error: insErr } = await admin
      .from("product_evaluations")
      .insert({
        product_id: input.productId,
        status: validated.status,
        item_scores: validated.computed.normalizedItems,
        category_scores: validated.computed.categoryScores,
        total_score: validated.computed.totalScore,
        completed_item_count: validated.computed.completedItemCount,
        overall_comment: validated.overallComment,
        recommendation: validated.recommendation,
        regulatory_status: regStatus,
        regulatory_updated_by: regChanged ? auth.actor.staffId : null,
        regulatory_updated_at: regChanged ? nowIso : null,
        version: 1,
        last_modified_by: auth.actor.staffId,
        last_modified_by_name: auth.actor.staffName,
        last_saved_at: nowIso,
        completed_at: validated.status === "COMPLETED" ? nowIso : null,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select("*")
      .single();

    if (insErr) {
      // Handle concurrent first-insert race (23505 unique_violation on product_id PK)
      if (insErr.code === "23505") {
        const { data: latest } = await admin
          .from("product_evaluations")
          .select("version, last_modified_by_name, last_saved_at")
          .eq("product_id", input.productId)
          .maybeSingle();
        return {
          ok: false,
          errorCode: "CONFLICT",
          error: "다른 관리자가 방금 평가를 생성했습니다. 최신 데이터를 불러온 후 다시 저장해 주세요.",
          conflict: latest
            ? {
                currentVersion: Number(latest.version ?? 1),
                lastModifiedByName: latest.last_modified_by_name ?? null,
                lastSavedAt: latest.last_saved_at ?? null,
              }
            : undefined,
        };
      }
      return { ok: false, errorCode: "DATABASE_ERROR", error: insErr.message };
    }

    revalidatePath("/admin/products");
    revalidatePath(`/admin/products/${input.productId}`);
    return { ok: true, data: mapDbRowToEvaluationRecord(inserted) };
  }

  // Existing row: enforce optimistic version match
  const currentVersion = Number(existing.version ?? 1);
  if (expectedVersion !== currentVersion) {
    return {
      ok: false,
      errorCode: "CONFLICT",
      error: "다른 관리자가 방금 이 평가를 수정했습니다. 최신 내용을 불러온 뒤 다시 저장해 주세요.",
      conflict: {
        currentVersion,
        lastModifiedByName: existing.last_modified_by_name ?? null,
        lastSavedAt: existing.last_saved_at ?? null,
      },
    };
  }

  const nextRegulatoryStatus =
    validated.regulatoryStatus ??
    (isValidEvaluationRegulatoryStatus(existing.regulatory_status)
      ? existing.regulatory_status
      : "PENDING");
  const regChanged =
    validated.regulatoryStatus !== undefined &&
    validated.regulatoryStatus !== existing.regulatory_status;

  const { data: updated, error: updErr } = await admin
    .from("product_evaluations")
    .update({
      status: validated.status,
      item_scores: validated.computed.normalizedItems,
      category_scores: validated.computed.categoryScores,
      total_score: validated.computed.totalScore,
      completed_item_count: validated.computed.completedItemCount,
      overall_comment: validated.overallComment,
      recommendation: validated.recommendation,
      regulatory_status: nextRegulatoryStatus,
      regulatory_updated_by: regChanged ? auth.actor.staffId : existing.regulatory_updated_by,
      regulatory_updated_at: regChanged ? nowIso : existing.regulatory_updated_at,
      version: currentVersion + 1,
      last_modified_by: auth.actor.staffId,
      last_modified_by_name: auth.actor.staffName,
      last_saved_at: nowIso,
      completed_at: validated.status === "COMPLETED" ? nowIso : null,
      updated_at: nowIso,
    })
    .eq("product_id", input.productId)
    .eq("version", currentVersion)
    .select("*")
    .maybeSingle();

  if (updErr) {
    return { ok: false, errorCode: "DATABASE_ERROR", error: updErr.message };
  }

  if (!updated) {
    const { data: latest } = await admin
      .from("product_evaluations")
      .select("version, last_modified_by_name, last_saved_at")
      .eq("product_id", input.productId)
      .maybeSingle();
    return {
      ok: false,
      errorCode: "CONFLICT",
      error: "동시 수정 충돌이 발생했습니다. 최신 평가 내용을 불러온 뒤 다시 저장해 주세요.",
      conflict: latest
        ? {
            currentVersion: Number(latest.version ?? currentVersion),
            lastModifiedByName: latest.last_modified_by_name ?? null,
            lastSavedAt: latest.last_saved_at ?? null,
          }
        : undefined,
    };
  }

  revalidatePath("/admin/products");
  revalidatePath(`/admin/products/${input.productId}`);
  return { ok: true, data: mapDbRowToEvaluationRecord(updated) };
}

/**
 * 3. Independently updates the Evaluation-scoped Regulatory Status (PENDING | PASS | FAIL).
 *    Allowed for all active Admin users. Updates last_modified_by, last_saved_at, and version.
 *    NEVER modifies `product_regulatory_compliance` or `products` status columns.
 */
export async function adminUpdateEvaluationRegulatoryStatus(
  input: UpdateEvaluationRegulatoryStatusInput
): Promise<EvaluationActionResult<ProductEvaluationRecord>> {
  const auth = await resolveActiveAdminActor();
  if (!auth.ok) return auth;

  if (!input.productId || !input.productId.trim()) {
    return { ok: false, errorCode: "VALIDATION_ERROR", error: "유효한 상품 ID가 필요합니다." };
  }
  if (!isValidEvaluationRegulatoryStatus(input.regulatoryStatus)) {
    return {
      ok: false,
      errorCode: "INVALID_REGULATORY_STATUS",
      error: "규제 판정은 PENDING, PASS, FAIL 중 하나여야 합니다.",
    };
  }

  const admin = createAdminClient();
  const { data: prod, error: prodErr } = await admin
    .from("products")
    .select("id")
    .eq("id", input.productId)
    .maybeSingle();

  if (prodErr) {
    return { ok: false, errorCode: "DATABASE_ERROR", error: prodErr.message };
  }
  if (!prod) {
    return { ok: false, errorCode: "PRODUCT_NOT_FOUND", error: "상품을 찾을 수 없습니다." };
  }

  const nowIso = new Date().toISOString();
  const expectedVersion =
    input.expectedVersion === null || input.expectedVersion === undefined
      ? 0
      : Number(input.expectedVersion);

  const { data: existing, error: existErr } = await admin
    .from("product_evaluations")
    .select("version, last_modified_by_name, last_saved_at")
    .eq("product_id", input.productId)
    .maybeSingle();

  if (existErr) {
    return { ok: false, errorCode: "DATABASE_ERROR", error: existErr.message };
  }

  if (!existing) {
    if (expectedVersion > 0) {
      return {
        ok: false,
        errorCode: "CONFLICT",
        error: "평가 버전 정보가 일치하지 않습니다. 새로고침 후 다시 시도해 주세요.",
      };
    }

    const { data: inserted, error: insErr } = await admin
      .from("product_evaluations")
      .insert({
        product_id: input.productId,
        status: input.regulatoryStatus === "PENDING" ? "NOT_EVALUATED" : "IN_PROGRESS",
        item_scores: {},
        category_scores: {
          CUSTOMER_FIT: 0,
          PRICE_COMPETITIVENESS: 0,
          PRODUCT_DIFFERENTIATION: 0,
          SUPPLY_STABILITY: 0,
          OPERATIONAL_FIT: 0,
          US_COMPLIANCE_READINESS: 0,
        },
        total_score: null,
        completed_item_count: 0,
        regulatory_status: input.regulatoryStatus,
        regulatory_updated_by: auth.actor.staffId,
        regulatory_updated_at: nowIso,
        version: 1,
        last_modified_by: auth.actor.staffId,
        last_modified_by_name: auth.actor.staffName,
        last_saved_at: nowIso,
        created_at: nowIso,
        updated_at: nowIso,
      })
      .select("*")
      .single();

    if (insErr) {
      if (insErr.code === "23505") {
        const { data: latest } = await admin
          .from("product_evaluations")
          .select("version, last_modified_by_name, last_saved_at")
          .eq("product_id", input.productId)
          .maybeSingle();
        return {
          ok: false,
          errorCode: "CONFLICT",
          error: "다른 관리자가 방금 평가를 생성했습니다. 최신 내용을 불러온 뒤 다시 시도해 주세요.",
          conflict: latest
            ? {
                currentVersion: Number(latest.version ?? 1),
                lastModifiedByName: latest.last_modified_by_name ?? null,
                lastSavedAt: latest.last_saved_at ?? null,
              }
            : undefined,
        };
      }
      return { ok: false, errorCode: "DATABASE_ERROR", error: insErr.message };
    }

    revalidatePath("/admin/products");
    revalidatePath(`/admin/products/${input.productId}`);
    return { ok: true, data: mapDbRowToEvaluationRecord(inserted) };
  }

  const currentVersion = Number(existing.version ?? 1);
  if (expectedVersion !== currentVersion) {
    return {
      ok: false,
      errorCode: "CONFLICT",
      error: "다른 관리자가 방금 평가를 수정했습니다. 최신 내용을 불러온 뒤 다시 시도해 주세요.",
      conflict: {
        currentVersion,
        lastModifiedByName: existing.last_modified_by_name ?? null,
        lastSavedAt: existing.last_saved_at ?? null,
      },
    };
  }

  const { data: updated, error: updErr } = await admin
    .from("product_evaluations")
    .update({
      regulatory_status: input.regulatoryStatus,
      regulatory_updated_by: auth.actor.staffId,
      regulatory_updated_at: nowIso,
      version: currentVersion + 1,
      last_modified_by: auth.actor.staffId,
      last_modified_by_name: auth.actor.staffName,
      last_saved_at: nowIso,
      updated_at: nowIso,
    })
    .eq("product_id", input.productId)
    .eq("version", currentVersion)
    .select("*")
    .maybeSingle();

  if (updErr) {
    return { ok: false, errorCode: "DATABASE_ERROR", error: updErr.message };
  }
  if (!updated) {
    const { data: latest } = await admin
      .from("product_evaluations")
      .select("version, last_modified_by_name, last_saved_at")
      .eq("product_id", input.productId)
      .maybeSingle();
    return {
      ok: false,
      errorCode: "CONFLICT",
      error: "동시 수정 충돌이 발생했습니다. 최신 내용을 불러온 뒤 다시 시도해 주세요.",
      conflict: latest
        ? {
            currentVersion: Number(latest.version ?? currentVersion),
            lastModifiedByName: latest.last_modified_by_name ?? null,
            lastSavedAt: latest.last_saved_at ?? null,
          }
        : undefined,
    };
  }

  revalidatePath("/admin/products");
  revalidatePath(`/admin/products/${input.productId}`);
  return { ok: true, data: mapDbRowToEvaluationRecord(updated) };
}

/**
 * 4. Batch-fetches evaluation summaries for Admin Products Listing (`app/admin/products/page.tsx`).
 *    Incomplete scores are NEVER exposed in `completedScore` / `displayScore`.
 */
export async function adminGetBatchProductEvaluations(
  productIds: string[]
): Promise<EvaluationActionResult<Record<string, ProductListingEvaluationSummary>>> {
  const auth = await resolveActiveAdminActor();
  if (!auth.ok) return auth;

  const uniqueIds = Array.from(new Set(productIds.filter((id) => Boolean(id && id.trim()))));
  const summaryMap: Record<string, ProductListingEvaluationSummary> = {};

  if (uniqueIds.length === 0) {
    return { ok: true, data: summaryMap };
  }

  const admin = createAdminClient();
  const { data: rows, error } = await admin
    .from("product_evaluations")
    .select(
      "product_id, status, total_score, completed_item_count, regulatory_status, recommendation, last_saved_at, last_modified_by_name"
    )
    .in("product_id", uniqueIds);

  if (error) {
    return { ok: false, errorCode: "DATABASE_ERROR", error: error.message };
  }

  const byId = new Map<string, any>();
  for (const r of rows ?? []) {
    byId.set(String(r.product_id), r);
  }

  for (const id of uniqueIds) {
    summaryMap[id] = toProductListingEvaluationSummary(id, byId.get(id) ?? null);
  }

  return { ok: true, data: summaryMap };
}
