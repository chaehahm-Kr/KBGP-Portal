"use server";

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { verifyAdminSession, getAdminStaffContext } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { fetchAllRows } from "@/lib/supabase/fetch-all";
import { isComplianceV1Enabled } from "@/lib/compliance/v1-feature-gate";
import { recordProductChangeLog } from "@/lib/product/audit";
import {
  BULK_IMPORT_MAX_FILE_BYTES,
  BULK_MEDIA_MAX_IMAGES_PER_PRODUCT,
  type BulkImportExecutionResult,
  type BulkMediaBatchResult,
  type BulkMediaFailureItem,
  type BulkNormalizedProductPayload,
  type BulkPendingMediaTask,
  type BulkPreviewResult,
  type BulkReferenceBrand,
  type BulkReferenceCategory,
  type BulkReferenceCommonAttribute,
  type BulkReferenceManufacturingFacility,
  type BulkRejectedRowItem,
} from "@/lib/product/bulk-import-types";
import { parseAndValidateBulkProductWorkbook } from "@/lib/product/bulk-import-validator";
import {
  generateAnnotatedErrorWorkbookBuffer,
  generateBulkImportErrorBuffer,
  generateBulkProductTemplateBuffer,
} from "@/lib/product/bulk-import-template";
import { downloadVerifiedProductImage } from "@/lib/product/bulk-media-ingestor";
import { applyComplianceV1PostCreateWrites } from "@/lib/product/bulk-import-compliance-compensation";
import {
  buildAdminProductInsertRow,
  isAdminBulkImportAuthorized,
} from "@/lib/product/admin-bulk-import-helpers";

// Server-side in-flight and short-TTL idempotency protection for Admin batches
const adminInFlightBatchKeys = new Set<string>();
const adminCompletedBatchTimestamps = new Map<string, number>();
const ADMIN_COMPLETED_BATCH_TTL_MS = 60 * 1000; // 60s rapid duplicate-click guard

const MAX_MEDIA_PRODUCTS_PER_BATCH = 10;
const MEDIA_DOWNLOAD_CONCURRENCY = 4;

function pruneAdminExpiredBatchKeys() {
  const now = Date.now();
  for (const [k, ts] of adminCompletedBatchTimestamps.entries()) {
    if (now - ts > ADMIN_COMPLETED_BATCH_TTL_MS) {
      adminCompletedBatchTimestamps.delete(k);
    }
  }
}

function computeAdminBatchFingerprint(
  items: Array<{ companyId: string; sku: string }>
): string {
  const canonical = items
    .map((item) => `${item.companyId}::${item.sku}`)
    .sort()
    .join("|");
  return crypto.createHash("sha256").update(`admin:${canonical}`).digest("hex").slice(0, 32);
}

interface AdminBulkImportActor {
  userId: string;
  email: string;
  name: string;
  baseRole: string;
  roles: string[];
  isSuperAdmin: boolean;
}

async function requireAdminBulkImportAuth(): Promise<AdminBulkImportActor> {
  const session = await verifyAdminSession();
  const staff = await getAdminStaffContext();
  const admin = createAdminClient();

  const { data: roleRows } = await admin
    .from("staff_roles")
    .select("role")
    .eq("staff_id", session.userId);

  const roles = (roleRows ?? []).map((r: any) => String(r.role));
  if (
    !isAdminBulkImportAuthorized({
      isSuperAdmin: staff.isSuperAdmin,
      baseRole: staff.baseRole,
      roles,
    })
  ) {
    throw new Error(
      "권한이 없습니다. 조회 전용(Executive Viewer) 계정은 상품 대량 등록을 수행할 수 없습니다."
    );
  }

  return {
    userId: session.userId,
    email: session.email,
    name: staff.name || session.email.split("@")[0] || "Admin",
    baseRole: staff.baseRole,
    roles,
    isSuperAdmin: staff.isSuperAdmin,
  };
}

async function loadAdminBulkValidationReferenceData(isV1 = false): Promise<{
  brands: BulkReferenceBrand[];
  categories: BulkReferenceCategory[];
  commonAttributes: BulkReferenceCommonAttribute[];
  manufacturingFacilities?: BulkReferenceManufacturingFacility[];
  existingSkusByCompany: Map<string, Set<string>>;
  existingUpcs: Set<string>;
  existingEans: Set<string>;
}> {
  const admin = createAdminClient();

  const [
    companiesRes,
    brandsRes,
    categoriesRes,
    productsRes,
    commonAttrsRes,
    commonOptsRes,
  ] = await Promise.all([
    fetchAllRows<any>((from, to) =>
      admin.from("companies").select("id, name").order("name", { ascending: true }).range(from, to)
    ),
    fetchAllRows<any>((from, to) =>
      admin
        .from("brands")
        .select("id, name, company_id, is_active")
        .order("name", { ascending: true })
        .range(from, to)
    ),
    admin
      .from("categories")
      .select("code, name_ko, name_en, depth, parent_code, is_final, is_active, display_order")
      .order("depth", { ascending: true })
      .order("display_order", { ascending: true }),
    fetchAllRows<any>((from, to) =>
      admin
        .from("products")
        .select("company_id, manufacture_sku, upc, ean")
        .order("id", { ascending: true })
        .range(from, to)
    ),
    admin
      .from("attributes")
      .select(
        "code, name_ko, name_en, input_type, is_multiple, unit_set, allow_na, allow_other, brand_editable, admin_only, is_active, display_order"
      )
      .eq("scope", "COMMON")
      .eq("is_active", true)
      .order("display_order", { ascending: true }),
    admin
      .from("attribute_options")
      .select("attribute_code, option_code, option_ko, option_en, display_order")
      .eq("is_active", true)
      .order("display_order", { ascending: true }),
  ]);

  const companyNameById = new Map<string, string>();
  for (const c of companiesRes.data ?? []) {
    if (c.id) {
      companyNameById.set(String(c.id), String(c.name || ""));
    }
  }

  const brands: BulkReferenceBrand[] = (brandsRes.data ?? [])
    .filter((b: any) => Boolean(b.id && b.company_id && companyNameById.has(String(b.company_id))))
    .map((b: any) => {
      const companyId = String(b.company_id);
      return {
        id: String(b.id),
        name: String(b.name || ""),
        is_active: b.is_active !== false,
        company_id: companyId,
        company_name: companyNameById.get(companyId) || "",
      };
    });

  const categories: BulkReferenceCategory[] = (categoriesRes.data ?? []).map((c: any) => ({
    code: String(c.code),
    name_ko: String(c.name_ko || ""),
    name_en: c.name_en ? String(c.name_en) : null,
    depth: Number(c.depth),
    parent_code: c.parent_code ? String(c.parent_code) : null,
    is_final: Boolean(c.is_final),
    is_active: c.is_active !== false,
    display_order: Number(c.display_order ?? 0),
  }));

  const optionsByAttrCode = new Map<
    string,
    Array<{ optionCode: string; optionKo: string; optionEn: string | null; displayOrder: number }>
  >();
  for (const o of commonOptsRes.data ?? []) {
    const attrCode = String(o.attribute_code || "");
    if (!attrCode) continue;
    const list = optionsByAttrCode.get(attrCode) ?? [];
    list.push({
      optionCode: String(o.option_code),
      optionKo: String(o.option_ko || ""),
      optionEn: o.option_en ? String(o.option_en) : null,
      displayOrder: Number(o.display_order ?? 0),
    });
    optionsByAttrCode.set(attrCode, list);
  }

  const commonAttributes: BulkReferenceCommonAttribute[] = (commonAttrsRes.data ?? []).map(
    (a: any) => ({
      code: String(a.code),
      nameKo: String(a.name_ko || ""),
      nameEn: a.name_en ? String(a.name_en) : null,
      inputType: String(a.input_type || "SINGLE_SELECT"),
      isMultiple: Boolean(a.is_multiple),
      unitSet: a.unit_set ? String(a.unit_set) : null,
      allowNa: Boolean(a.allow_na),
      allowOther: Boolean(a.allow_other),
      brandEditable: a.brand_editable !== false,
      adminOnly: Boolean(a.admin_only),
      isActive: a.is_active !== false,
      options: optionsByAttrCode.get(String(a.code)) ?? [],
    })
  );

  const existingSkusByCompany = new Map<string, Set<string>>();
  const existingUpcs = new Set<string>();
  const existingEans = new Set<string>();

  for (const p of productsRes.data ?? []) {
    const cid = p.company_id ? String(p.company_id) : "";
    if (cid && p.manufacture_sku && String(p.manufacture_sku).trim() !== "") {
      let companySkuSet = existingSkusByCompany.get(cid);
      if (!companySkuSet) {
        companySkuSet = new Set<string>();
        existingSkusByCompany.set(cid, companySkuSet);
      }
      companySkuSet.add(String(p.manufacture_sku).trim().toUpperCase());
    }
    if (p.upc && String(p.upc).trim() !== "") {
      existingUpcs.add(String(p.upc).trim());
    }
    if (p.ean && String(p.ean).trim() !== "") {
      existingEans.add(String(p.ean).trim());
    }
  }

  let manufacturingFacilities: BulkReferenceManufacturingFacility[] | undefined = undefined;
  if (isV1) {
    try {
      const { data: locRows, error: locErr } = await fetchAllRows<any>((from, to) =>
        admin
          .from("company_shipping_origins")
          .select(
            "id, company_id, facility_code, name, country, city, location_type, status, manufacturer_legal_name_en"
          )
          .in("location_type", ["MANUFACTURING_FACILITY", "SHIPPING_AND_MANUFACTURING"])
          .order("created_at", { ascending: true })
          .range(from, to)
      );

      if (!locErr && locRows && locRows.length > 0) {
        const facilityIds = locRows.map((r: any) => r.id);
        const compMap = new Map<string, any>();
        for (let i = 0; i < facilityIds.length; i += 200) {
          const slice = facilityIds.slice(i, i + 200);
          const { data: compRows } = await admin
            .from("manufacturing_facility_compliance")
            .select("facility_id, fei_number, fei_status, mocra_facility_status, otc_facility_status")
            .in("facility_id", slice);
          for (const c of compRows ?? []) {
            compMap.set(c.facility_id, c);
          }
        }

        manufacturingFacilities = locRows.map((loc: any) => {
          const comp = compMap.get(loc.id);
          const cid = loc.company_id ? String(loc.company_id) : "";
          return {
            id: String(loc.id),
            company_id: cid,
            company_name: companyNameById.get(cid) || "",
            facility_code: String(loc.facility_code || ""),
            manufacturer_legal_name_en: String(loc.manufacturer_legal_name_en || loc.name || ""),
            name: String(loc.name || ""),
            country: String(loc.country || "KR"),
            city: String(loc.city || ""),
            fei_number: comp?.fei_number || null,
            fei_status: String(comp?.fei_status || "UNKNOWN"),
            mocra_facility_status: String(comp?.mocra_facility_status || "UNKNOWN"),
            otc_facility_status: String(comp?.otc_facility_status || "UNKNOWN"),
            is_active: loc.status === "active",
          };
        });
      } else {
        manufacturingFacilities = [];
      }
    } catch (facErr) {
      console.warn("[AdminBulkImport] Failed to query manufacturing facilities:", facErr);
      manufacturingFacilities = [];
    }
  }

  return {
    brands,
    categories,
    commonAttributes,
    manufacturingFacilities,
    existingSkusByCompany,
    existingUpcs,
    existingEans,
  };
}

function emptyAdminFailureResult(error: string, totalUploadedRows = 0): BulkImportExecutionResult {
  return {
    success: false,
    error,
    totalUploadedRows,
    createdCount: 0,
    rejectedCount: totalUploadedRows,
    duplicateCount: 0,
    validationErrorCount: 0,
    commonAttributesSavedCount: 0,
    videosImportedCount: 0,
    facilitiesLinkedCount: 0,
    regulatoryDeclarationsSavedCount: 0,
    createdProductIds: [],
    rejectedRows: [],
    pendingMediaTasks: [],
    mediaFailures: [],
  };
}

export async function adminDownloadBulkProductTemplateAction(): Promise<{
  success: boolean;
  base64?: string;
  fileName?: string;
  activeBrandCount?: number;
  error?: string;
}> {
  try {
    await requireAdminBulkImportAuth();
    const isV1 = isComplianceV1Enabled();

    const { brands, categories, commonAttributes, manufacturingFacilities } =
      await loadAdminBulkValidationReferenceData(isV1);
    const activeBrands = brands.filter((b) => b.is_active);

    const buffer = await generateBulkProductTemplateBuffer({
      brands,
      categories,
      commonAttributes,
      manufacturingFacilities,
      isComplianceV1: isV1,
    });

    const dateTag = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return {
      success: true,
      base64: buffer.toString("base64"),
      fileName: `KSN_Admin_Product_Bulk_Template_${dateTag}.xlsx`,
      activeBrandCount: activeBrands.length,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "어드민 Excel 양식을 생성하지 못했습니다.",
    };
  }
}

export async function adminValidateBulkProductExcelAction(
  formData: FormData
): Promise<BulkPreviewResult> {
  try {
    await requireAdminBulkImportAuth();
    const file = formData.get("file");

    if (!file || !(file instanceof File)) {
      return {
        success: false,
        error: "업로드할 .xlsx Excel 파일을 선택해 주세요.",
      };
    }

    if (file.size > BULK_IMPORT_MAX_FILE_BYTES) {
      return {
        success: false,
        error: "파일 크기가 허용 한도(10 MB)를 초과했습니다.",
      };
    }

    const isV1 = isComplianceV1Enabled();
    const refData = await loadAdminBulkValidationReferenceData(isV1);

    if (refData.brands.filter((b) => b.is_active).length === 0) {
      return {
        success: false,
        error:
          "시스템에 등록된 활성 브랜드가 없습니다. 브랜드를 먼저 등록하거나 활성화한 후 이용해 주세요.",
      };
    }

    const arrayBuffer = await file.arrayBuffer();
    const preview = parseAndValidateBulkProductWorkbook({
      fileName: file.name,
      buffer: new Uint8Array(arrayBuffer),
      companyBrands: refData.brands,
      allCategories: refData.categories,
      commonAttributes: refData.commonAttributes,
      manufacturingFacilities: refData.manufacturingFacilities,
      existingCompanySkus: new Set<string>(),
      existingSkusByCompany: refData.existingSkusByCompany,
      existingUpcs: refData.existingUpcs,
      existingEans: refData.existingEans,
      isComplianceV1: isV1,
      mode: "admin",
    });

    if (!preview.success || !preview.rows) {
      return preview;
    }

    const importableItems = preview.rows
      .filter((r) => r.status !== "INVALID" && r.payload && r.payload.company_id)
      .map((r) => ({
        companyId: r.payload!.company_id!,
        sku: r.payload!.manufacture_sku,
      }));

    const batchFingerprint = computeAdminBatchFingerprint(importableItems);

    return {
      ...preview,
      batchFingerprint,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "Excel 파일 검증 중 오류가 발생했습니다.",
    };
  }
}

export async function adminExecuteBulkProductImportAction(
  formData: FormData
): Promise<BulkImportExecutionResult> {
  pruneAdminExpiredBatchKeys();

  const lockKeys: string[] = [];
  try {
    const actor = await requireAdminBulkImportAuth();
    const file = formData.get("file");
    const clientSubmissionKey = String(formData.get("submissionKey") || "").trim();

    if (!file || !(file instanceof File)) {
      return emptyAdminFailureResult(
        "업로드된 Excel 파일 정보를 찾을 수 없습니다. 파일을 다시 선택해 주세요."
      );
    }

    if (file.size > BULK_IMPORT_MAX_FILE_BYTES) {
      return emptyAdminFailureResult("파일 크기가 허용 한도(10 MB)를 초과했습니다.");
    }

    if (clientSubmissionKey) {
      const scopedSubmissionKey = `sub:admin:${actor.userId}:${clientSubmissionKey}`;
      if (
        adminInFlightBatchKeys.has(scopedSubmissionKey) ||
        adminCompletedBatchTimestamps.has(scopedSubmissionKey)
      ) {
        return emptyAdminFailureResult(
          "이미 처리 중이거나 등록 완료된 요청입니다. 중복 등록이 차단되었습니다."
        );
      }
      adminInFlightBatchKeys.add(scopedSubmissionKey);
      lockKeys.push(scopedSubmissionKey);
    }

    // Server-side full re-validation against live database state (never trust client preview or ownership IDs)
    const isV1 = isComplianceV1Enabled();
    const refData = await loadAdminBulkValidationReferenceData(isV1);
    const arrayBuffer = await file.arrayBuffer();
    const revalidated = parseAndValidateBulkProductWorkbook({
      fileName: file.name,
      buffer: new Uint8Array(arrayBuffer),
      companyBrands: refData.brands,
      allCategories: refData.categories,
      commonAttributes: refData.commonAttributes,
      manufacturingFacilities: refData.manufacturingFacilities,
      existingCompanySkus: new Set<string>(),
      existingSkusByCompany: refData.existingSkusByCompany,
      existingUpcs: refData.existingUpcs,
      existingEans: refData.existingEans,
      isComplianceV1: isV1,
      mode: "admin",
    });

    if (!revalidated.success || !revalidated.rows || !revalidated.summary) {
      return emptyAdminFailureResult(revalidated.error || "서버 데이터 검증에 실패했습니다.");
    }

    // Build authoritative server-side brandId -> { companyId, companyName, brandName } lookup
    const brandAuthById = new Map<
      string,
      { companyId: string; companyName: string; brandName: string }
    >();
    for (const b of refData.brands) {
      if (b.is_active && b.company_id) {
        brandAuthById.set(b.id, {
          companyId: b.company_id,
          companyName: b.company_name || "",
          brandName: b.name,
        });
      }
    }

    const validCandidateRows = revalidated.rows.filter(
      (r) =>
        r.status !== "INVALID" &&
        r.payload !== null &&
        brandAuthById.has(r.payload.brand_id)
    );
    const invalidCandidateRows = revalidated.rows.filter(
      (r) =>
        r.status === "INVALID" ||
        !r.payload ||
        !brandAuthById.has(r.payload.brand_id)
    );

    if (validCandidateRows.length > 0) {
      const fingerprintKey = `fp:admin:${computeAdminBatchFingerprint(
        validCandidateRows.map((r) => ({
          companyId: brandAuthById.get(r.payload!.brand_id)!.companyId,
          sku: r.payload!.manufacture_sku,
        }))
      )}`;
      if (adminInFlightBatchKeys.has(fingerprintKey)) {
        return emptyAdminFailureResult(
          "동일한 상품 묶음이 현재 등록 처리 중입니다. 중복 요청이 차단되었습니다.",
          revalidated.rows.length
        );
      }
      adminInFlightBatchKeys.add(fingerprintKey);
      lockKeys.push(fingerprintKey);
    }

    const batchId = crypto.randomUUID();
    const admin = createAdminClient();

    const rejectedRows: BulkRejectedRowItem[] = invalidCandidateRows.map((row) => ({
      excelRowNumber: row.excelRowNumber,
      manufactureSku: row.rawManufactureSku || "",
      productName: row.rawProductNameEn || "",
      errorReason:
        row.errors.join(" | ") || "유효한 브랜드 또는 소속 회사 정보를 확인할 수 없습니다.",
      correctiveGuidance:
        row.correctiveGuidance.join(" | ") ||
        "오류 항목을 수정한 후 다시 업로드해 주세요.",
      isDuplicate: row.isDuplicateError,
    }));

    let duplicateCount = invalidCandidateRows.filter((r) => r.isDuplicateError).length;
    let validationErrorCount = invalidCandidateRows.filter((r) => !r.isDuplicateError).length;

    const createdProducts: Array<{
      id: string;
      companyId: string;
      companyName: string;
      excelRowNumber: number;
      sku: string;
      nameEn: string;
      brandName: string;
      payload: BulkNormalizedProductPayload;
    }> = [];

    // 1. Insert validated Draft products in bounded chunks of 50 with per-row fallback on DB unique collision
    const CHUNK_SIZE = 50;
    for (let start = 0; start < validCandidateRows.length; start += CHUNK_SIZE) {
      const chunk = validCandidateRows.slice(start, start + CHUNK_SIZE);
      const insertPayloads = chunk.map((r) => {
        const authBrand = brandAuthById.get(r.payload!.brand_id)!;
        return buildAdminProductInsertRow(authBrand.companyId, r.payload!);
      });

      const { data: insertedChunk, error: chunkError } = await admin
        .from("products")
        .insert(insertPayloads)
        .select("id, manufacture_sku, name_en");

      if (!chunkError && insertedChunk && insertedChunk.length === chunk.length) {
        insertedChunk.forEach((createdRow: any, idx: number) => {
          const row = chunk[idx];
          const authBrand = brandAuthById.get(row.payload!.brand_id)!;
          createdProducts.push({
            id: String(createdRow.id),
            companyId: authBrand.companyId,
            companyName: authBrand.companyName,
            excelRowNumber: row.excelRowNumber,
            sku: row.payload!.manufacture_sku,
            nameEn: row.payload!.name_en,
            brandName: authBrand.brandName,
            payload: row.payload!,
          });
        });
      } else {
        for (const row of chunk) {
          const authBrand = brandAuthById.get(row.payload!.brand_id)!;
          const singlePayload = buildAdminProductInsertRow(
            authBrand.companyId,
            row.payload!
          );
          const { data: singleCreated, error: singleErr } = await admin
            .from("products")
            .insert(singlePayload)
            .select("id")
            .single();

          if (!singleErr && singleCreated) {
            createdProducts.push({
              id: String(singleCreated.id),
              companyId: authBrand.companyId,
              companyName: authBrand.companyName,
              excelRowNumber: row.excelRowNumber,
              sku: row.payload!.manufacture_sku,
              nameEn: row.payload!.name_en,
              brandName: authBrand.brandName,
              payload: row.payload!,
            });
          } else {
            const isUniqueViolation = singleErr?.code === "23505";
            const msg = singleErr?.message || "";
            let reason = "데이터베이스 제약 조건으로 인해 등록되지 않았습니다.";
            let guidance = "입력값을 확인한 후 다시 시도해 주세요.";

            if (isUniqueViolation) {
              duplicateCount += 1;
              if (msg.toLowerCase().includes("ean")) {
                reason = `EAN 바코드 "${row.payload!.ean}"은(는) 이미 시스템에 등록되어 있습니다.`;
                guidance = "중복되지 않는 고유한 13자리 EAN 바코드를 입력해 주세요.";
              } else if (msg.toLowerCase().includes("upc")) {
                reason = `UPC 바코드 "${row.payload!.upc}"은(는) 이미 시스템에 등록되어 있습니다.`;
                guidance = "중복되지 않는 고유한 12자리 UPC 바코드를 입력해 주세요.";
              } else if (msg.toLowerCase().includes("sku")) {
                reason = `브랜드 SKU "${row.payload!.manufacture_sku}"은(는) 이미 등록된 상품입니다.`;
                guidance = "기존 SKU는 덮어쓰지 않습니다. 새로운 고유 브랜드 SKU를 지정해 주세요.";
              } else {
                reason = "중복된 식별 코드(SKU 또는 바코드)가 이미 존재합니다.";
                guidance = "브랜드 SKU, UPC, EAN이 중복되지 않는지 확인해 주세요.";
              }
            } else {
              validationErrorCount += 1;
              reason = `등록 실패: ${msg || "제약 조건 검증 오류"}`;
            }

            rejectedRows.push({
              excelRowNumber: row.excelRowNumber,
              manufactureSku: row.payload!.manufacture_sku,
              productName: row.payload!.name_en,
              errorReason: reason,
              correctiveGuidance: guidance,
              isDuplicate: isUniqueViolation,
            });
          }
        }
      }
    }

    rejectedRows.sort((a, b) => a.excelRowNumber - b.excelRowNumber);

    // 2. Compliance V1 post-create writes (grouped per resolved companyId)
    let facilitiesLinkedCount = 0;
    let regulatoryDeclarationsSavedCount = 0;
    const nowIso = new Date().toISOString();

    if (isV1 && createdProducts.length > 0) {
      const byCompany = new Map<string, typeof createdProducts>();
      for (const item of createdProducts) {
        const list = byCompany.get(item.companyId) ?? [];
        list.push(item);
        byCompany.set(item.companyId, list);
      }

      const survivingAll: typeof createdProducts = [];
      for (const [cid, companyItems] of byCompany.entries()) {
        const postCreate = await applyComplianceV1PostCreateWrites({
          createdProducts: companyItems,
          companyId: cid,
          actorId: actor.userId,
          nowIso,
          writer: {
            replaceProductManufacturingFacilities: async (rpcParams) => {
              const { error } = await admin.rpc(
                "replace_product_manufacturing_facilities",
                rpcParams
              );
              return { error: error ? { message: error.message } : null };
            },
            upsertProductRegulatoryCompliance: async (row) => {
              const { error } = await admin
                .from("product_regulatory_compliance")
                .upsert(row, { onConflict: "product_id" });
              return { error: error ? { message: error.message } : null };
            },
            deleteOrphanedProduct: async (productId) => {
              const { error } = await admin.from("products").delete().eq("id", productId);
              return { error: error ? { message: error.message } : null };
            },
          },
        });

        facilitiesLinkedCount += postCreate.facilitiesLinkedCount;
        regulatoryDeclarationsSavedCount += postCreate.regulatoryDeclarationsSavedCount;
        validationErrorCount += postCreate.validationErrorCountDelta;
        rejectedRows.push(...postCreate.rejectedRows);
        survivingAll.push(...postCreate.survivingProducts);
      }

      createdProducts.length = 0;
      createdProducts.push(...survivingAll);
      rejectedRows.sort((a, b) => a.excelRowNumber - b.excelRowNumber);
    }

    // 3. Save COMMON Product Attributes into product_attribute_values
    let commonAttributesSavedCount = 0;
    const allAttrRows: Array<{
      product_id: string;
      attribute_code: string;
      value_json: string | string[];
      text_value: string | null;
      updated_at: string;
    }> = [];

    for (const created of createdProducts) {
      for (const entry of created.payload.common_attributes) {
        allAttrRows.push({
          product_id: created.id,
          attribute_code: entry.attribute_code,
          value_json: entry.value_json,
          text_value: entry.text_value,
          updated_at: nowIso,
        });
      }
    }

    const ATTR_CHUNK_SIZE = 200;
    for (let start = 0; start < allAttrRows.length; start += ATTR_CHUNK_SIZE) {
      const attrChunk = allAttrRows.slice(start, start + ATTR_CHUNK_SIZE);
      const { error: attrErr } = await admin
        .from("product_attribute_values")
        .upsert(attrChunk, { onConflict: "product_id,attribute_code" });

      if (!attrErr) {
        commonAttributesSavedCount += attrChunk.length;
      } else {
        for (const singleAttr of attrChunk) {
          const { error: singleAttrErr } = await admin
            .from("product_attribute_values")
            .upsert(singleAttr, { onConflict: "product_id,attribute_code" });
          if (!singleAttrErr) {
            commonAttributesSavedCount += 1;
          } else {
            console.warn(
              `[AdminBulkImport] Attribute save warning (${singleAttr.product_id} / ${singleAttr.attribute_code}):`,
              singleAttrErr.message
            );
          }
        }
      }
    }

    // 4. Save Product Video URLs into product_videos (using each product's server-resolved companyId)
    let videosImportedCount = 0;
    const mediaFailures: BulkMediaFailureItem[] = [];
    const videoCandidates = createdProducts.filter((c) => Boolean(c.payload.product_video_url));

    const VIDEO_CHUNK_SIZE = 50;
    for (let start = 0; start < videoCandidates.length; start += VIDEO_CHUNK_SIZE) {
      const vChunk = videoCandidates.slice(start, start + VIDEO_CHUNK_SIZE);
      const vInsertRows = vChunk.map((c) => ({
        product_id: c.id,
        company_id: c.companyId,
        video_url: c.payload.product_video_url!,
        position: 0,
      }));

      const { error: vChunkErr } = await admin.from("product_videos").insert(vInsertRows);
      if (!vChunkErr) {
        videosImportedCount += vChunk.length;
      } else {
        for (const c of vChunk) {
          const { error: vSingleErr } = await admin.from("product_videos").insert({
            product_id: c.id,
            company_id: c.companyId,
            video_url: c.payload.product_video_url!,
            position: 0,
          });
          if (!vSingleErr) {
            videosImportedCount += 1;
          } else {
            mediaFailures.push({
              excelRowNumber: c.excelRowNumber,
              productId: c.id,
              manufactureSku: c.sku,
              productNameEn: c.nameEn,
              columnHeader: "제품 동영상 URL (Product Video URL)",
              slotNumber: 11,
              url: c.payload.product_video_url!,
              errorReason: `동영상 링크 저장 실패: ${vSingleErr.message}`,
              correctiveGuidance:
                "상품 상세 페이지의 미디어 탭에서 소개 영상 URL을 직접 등록할 수 있습니다.",
            });
          }
        }
      }
    }

    // 5. Build chunkable Phase-2 image ingestion tasks
    const pendingMediaTasks: BulkPendingMediaTask[] = createdProducts
      .filter((c) => c.payload.image_urls.length > 0)
      .map((c) => ({
        excelRowNumber: c.excelRowNumber,
        productId: c.id,
        manufactureSku: c.sku,
        productNameEn: c.nameEn,
        imageUrls: c.payload.image_urls,
      }));

    // 6. Record audit logs with ADMIN source and batchId (non-blocking best-effort)
    if (createdProducts.length > 0) {
      try {
        const AUDIT_CONCURRENCY = 20;
        for (let i = 0; i < createdProducts.length; i += AUDIT_CONCURRENCY) {
          const slice = createdProducts.slice(i, i + AUDIT_CONCURRENCY);
          await Promise.allSettled(
            slice.map((item) =>
              recordProductChangeLog({
                productId: item.id,
                userId: actor.userId,
                userName: actor.name,
                userEmail: actor.email,
                source: "ADMIN",
                companyName: item.companyName || "K SELECT Admin",
                section: "기본 정보",
                actionType: "CREATE",
                summary: `어드민 엑셀 대량 등록 (Admin Excel Bulk Upload · Batch ${batchId.slice(0, 8)}) 신규 Draft 생성 — SKU: ${item.sku}${
                  item.payload.common_attributes.length > 0
                    ? ` (공통 속성 ${item.payload.common_attributes.length}개 포함)`
                    : ""
                }`,
                changes: {
                  batch_id: { label: "배치 ID", before: null, after: batchId },
                  manufacture_sku: { label: "브랜드 SKU", before: null, after: item.sku },
                  name_en: { label: "제품명 (영문)", before: null, after: item.nameEn },
                  brandName: { label: "브랜드명", before: null, after: item.brandName },
                  companyName: { label: "소속 회사", before: null, after: item.companyName },
                  category_code: {
                    label: "카테고리 코드",
                    before: null,
                    after: item.payload.category_code,
                  },
                },
              })
            )
          );
        }
      } catch (auditErr) {
        console.warn("[AdminBulkImport] Non-fatal audit log warning:", auditErr);
      }

      revalidatePath("/admin/products");
      revalidatePath("/portal/products");
    }

    for (const k of lockKeys) {
      if (k.startsWith("sub:")) {
        adminCompletedBatchTimestamps.set(k, Date.now());
      }
    }

    let errorReportBase64: string | null = null;
    let errorReportFilename: string | null = null;
    if (rejectedRows.length > 0 || mediaFailures.length > 0) {
      const errBuf = await generateBulkImportErrorBuffer(rejectedRows, mediaFailures);
      errorReportBase64 = errBuf.toString("base64");
      const ts = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      errorReportFilename = `KSN_Admin_Bulk_Import_Report_${ts}.xlsx`;
    }

    return {
      success: true,
      batchId,
      totalUploadedRows: revalidated.rows.length,
      createdCount: createdProducts.length,
      rejectedCount: rejectedRows.length,
      duplicateCount,
      validationErrorCount,
      commonAttributesSavedCount,
      videosImportedCount,
      facilitiesLinkedCount: isV1 ? facilitiesLinkedCount : undefined,
      regulatoryDeclarationsSavedCount: isV1 ? regulatoryDeclarationsSavedCount : undefined,
      createdProductIds: createdProducts.map((c) => c.id),
      rejectedRows,
      pendingMediaTasks,
      mediaFailures,
      errorReportBase64,
      errorReportFilename,
    };
  } catch (err: any) {
    return emptyAdminFailureResult(
      err?.message || "어드민 상품 대량 등록 처리 중 예기치 않은 오류가 발생했습니다."
    );
  } finally {
    for (const k of lockKeys) {
      adminInFlightBatchKeys.delete(k);
    }
  }
}

function parseSlotAndDigestFromStoragePath(storagePath: string): {
  slotNumber: number | null;
  digestPrefix: string | null;
} {
  const base = storagePath.split("/").pop() || "";
  const match = /^s(\d{2})_([0-9a-f]{12})_/i.exec(base);
  if (!match) {
    return { slotNumber: null, digestPrefix: null };
  }
  return {
    slotNumber: Number(match[1]),
    digestPrefix: match[2].toLowerCase(),
  };
}

export async function adminIngestBulkProductMediaBatchAction(
  tasks: BulkPendingMediaTask[]
): Promise<BulkMediaBatchResult> {
  try {
    await requireAdminBulkImportAuth();

    if (!Array.isArray(tasks) || tasks.length === 0) {
      return {
        success: true,
        processedProducts: 0,
        imagesImportedCount: 0,
        duplicatesSkippedCount: 0,
        failures: [],
        retryTasks: [],
      };
    }

    const boundedTasks = tasks.slice(0, MAX_MEDIA_PRODUCTS_PER_BATCH);
    const admin = createAdminClient();

    const productIds = Array.from(new Set(boundedTasks.map((t) => t.productId)));
    const { data: targetProducts, error: fetchErr } = await admin
      .from("products")
      .select("id, company_id, manufacture_sku, name_en")
      .in("id", productIds);

    if (fetchErr) {
      return {
        success: false,
        error: `상품 정보 조회에 실패했습니다: ${fetchErr.message}`,
        processedProducts: 0,
        imagesImportedCount: 0,
        duplicatesSkippedCount: 0,
        failures: [],
        retryTasks: boundedTasks,
      };
    }

    const productCompanyMap = new Map<string, string>();
    for (const p of targetProducts ?? []) {
      if (p.id && p.company_id) {
        productCompanyMap.set(String(p.id), String(p.company_id));
      }
    }

    const { data: existingImageRows } = await admin
      .from("product_images")
      .select("id, product_id, storage_path, position")
      .in("product_id", productIds)
      .order("position", { ascending: true });

    const existingByProduct = new Map<
      string,
      Array<{ id: string; storage_path: string; position: number }>
    >();
    for (const img of existingImageRows ?? []) {
      const pid = String(img.product_id);
      const list = existingByProduct.get(pid) ?? [];
      list.push({
        id: String(img.id),
        storage_path: String(img.storage_path || ""),
        position: Number(img.position ?? 0),
      });
      existingByProduct.set(pid, list);
    }

    let imagesImportedCount = 0;
    let duplicatesSkippedCount = 0;
    const failures: BulkMediaFailureItem[] = [];
    const retryTasks: BulkPendingMediaTask[] = [];
    const touchedProductIds = new Set<string>();

    for (const task of boundedTasks) {
      const companyId = productCompanyMap.get(task.productId);
      if (!companyId) {
        for (const item of task.imageUrls) {
          failures.push({
            excelRowNumber: task.excelRowNumber,
            productId: task.productId,
            manufactureSku: task.manufactureSku,
            productNameEn: task.productNameEn,
            columnHeader: item.columnHeader,
            slotNumber: item.slotNumber,
            url: item.url,
            errorReason: "대상 상품 또는 소속 회사 정보를 찾을 수 없습니다.",
            correctiveGuidance: "상품 상세 페이지에서 이미지를 직접 업로드해 주세요.",
          });
        }
        continue;
      }

      const currentImages = existingByProduct.get(task.productId) ?? [];
      const existingSlots = new Set<number>();
      const existingDigestPrefixes = new Set<string>();
      for (const existing of currentImages) {
        const meta = parseSlotAndDigestFromStoragePath(existing.storage_path);
        if (meta.slotNumber !== null) existingSlots.add(meta.slotNumber);
        if (meta.digestPrefix !== null) existingDigestPrefixes.add(meta.digestPrefix);
      }

      const orderedItems = [...task.imageUrls]
        .slice(0, BULK_MEDIA_MAX_IMAGES_PER_PRODUCT)
        .sort((a, b) => a.slotNumber - b.slotNumber);

      const itemsToDownload = orderedItems.filter((item) => !existingSlots.has(item.slotNumber));
      if (itemsToDownload.length === 0) {
        continue;
      }

      const downloadResults = new Array<
        Awaited<ReturnType<typeof downloadVerifiedProductImage>>
      >(itemsToDownload.length);
      for (let i = 0; i < itemsToDownload.length; i += MEDIA_DOWNLOAD_CONCURRENCY) {
        const slice = itemsToDownload.slice(i, i + MEDIA_DOWNLOAD_CONCURRENCY);
        const settled = await Promise.all(
          slice.map((item) => downloadVerifiedProductImage(item.url))
        );
        settled.forEach((res, idx) => {
          downloadResults[i + idx] = res;
        });
      }

      const failedRetryUrls: BulkPendingMediaTask["imageUrls"] = [];
      let currentImageTotal = currentImages.length;
      let orderNeedsReindex = false;

      for (let idx = 0; idx < itemsToDownload.length; idx++) {
        const item = itemsToDownload[idx];
        const dl = downloadResults[idx];

        if (!dl.ok) {
          failures.push({
            excelRowNumber: task.excelRowNumber,
            productId: task.productId,
            manufactureSku: task.manufactureSku,
            productNameEn: task.productNameEn,
            columnHeader: item.columnHeader,
            slotNumber: item.slotNumber,
            url: item.url,
            errorReason: dl.errorReason,
            correctiveGuidance: dl.correctiveGuidance,
          });
          failedRetryUrls.push(item);
          continue;
        }

        if (currentImageTotal >= BULK_MEDIA_MAX_IMAGES_PER_PRODUCT) {
          failures.push({
            excelRowNumber: task.excelRowNumber,
            productId: task.productId,
            manufactureSku: task.manufactureSku,
            productNameEn: task.productNameEn,
            columnHeader: item.columnHeader,
            slotNumber: item.slotNumber,
            url: item.url,
            errorReason: `상품당 최대 이미지 한도(${BULK_MEDIA_MAX_IMAGES_PER_PRODUCT}장)를 초과했습니다.`,
            correctiveGuidance: "불필요한 기존 이미지를 정리한 뒤 추가해 주세요.",
          });
          continue;
        }

        const digestPrefix = dl.sha256.slice(0, 12).toLowerCase();
        if (existingDigestPrefixes.has(digestPrefix)) {
          duplicatesSkippedCount += 1;
          continue;
        }

        const slotTag = `s${String(item.slotNumber).padStart(2, "0")}`;
        const storagePath = `${companyId}/products/${task.productId}/images/${slotTag}_${digestPrefix}_${crypto.randomUUID()}.${dl.extension}`;

        const { error: uploadErr } = await admin.storage
          .from("company-uploads")
          .upload(storagePath, dl.buffer, {
            contentType: dl.mime,
            upsert: false,
          });

        if (uploadErr) {
          failures.push({
            excelRowNumber: task.excelRowNumber,
            productId: task.productId,
            manufactureSku: task.manufactureSku,
            productNameEn: task.productNameEn,
            columnHeader: item.columnHeader,
            slotNumber: item.slotNumber,
            url: item.url,
            errorReason: `스토리지 저장 실패: ${uploadErr.message}`,
            correctiveGuidance: "잠시 후 '실패 이미지 재시도' 버튼을 클릭하거나 상세 페이지에서 업로드해 주세요.",
          });
          failedRetryUrls.push(item);
          continue;
        }

        const provisionalPosition = currentImageTotal;
        const { data: insertedImg, error: insertImgErr } = await admin
          .from("product_images")
          .insert({
            product_id: task.productId,
            company_id: companyId,
            storage_path: storagePath,
            position: provisionalPosition,
          })
          .select("id")
          .single();

        if (insertImgErr || !insertedImg) {
          await admin.storage.from("company-uploads").remove([storagePath]).catch(() => {});
          failures.push({
            excelRowNumber: task.excelRowNumber,
            productId: task.productId,
            manufactureSku: task.manufactureSku,
            productNameEn: task.productNameEn,
            columnHeader: item.columnHeader,
            slotNumber: item.slotNumber,
            url: item.url,
            errorReason: `이미지 DB 등록 실패: ${insertImgErr?.message || "알 수 없는 오류"}`,
            correctiveGuidance: "잠시 후 '실패 이미지 재시도' 버튼을 클릭해 주세요.",
          });
          failedRetryUrls.push(item);
          continue;
        }

        currentImages.push({
          id: String(insertedImg.id),
          storage_path: storagePath,
          position: provisionalPosition,
        });
        existingSlots.add(item.slotNumber);
        existingDigestPrefixes.add(digestPrefix);
        currentImageTotal += 1;
        imagesImportedCount += 1;
        orderNeedsReindex = true;
        touchedProductIds.add(task.productId);
      }

      if (orderNeedsReindex && currentImages.length > 1) {
        const sortedImages = [...currentImages].sort((a, b) => {
          const slotA = parseSlotAndDigestFromStoragePath(a.storage_path).slotNumber ?? 999;
          const slotB = parseSlotAndDigestFromStoragePath(b.storage_path).slotNumber ?? 999;
          if (slotA !== slotB) return slotA - slotB;
          return a.position - b.position;
        });

        for (let pos = 0; pos < sortedImages.length; pos++) {
          if (sortedImages[pos].position !== pos) {
            await admin
              .from("product_images")
              .update({ position: pos })
              .eq("id", sortedImages[pos].id)
              .eq("product_id", task.productId)
              .eq("company_id", companyId);
            sortedImages[pos].position = pos;
          }
        }
        existingByProduct.set(task.productId, sortedImages);
      }

      if (failedRetryUrls.length > 0) {
        retryTasks.push({
          excelRowNumber: task.excelRowNumber,
          productId: task.productId,
          manufactureSku: task.manufactureSku,
          productNameEn: task.productNameEn,
          imageUrls: failedRetryUrls,
        });
      }
    }

    if (touchedProductIds.size > 0) {
      revalidatePath("/admin/products");
      revalidatePath("/portal/products");
      for (const pid of touchedProductIds) {
        revalidatePath(`/admin/products/${pid}`);
        revalidatePath(`/portal/products/${pid}`);
      }
    }

    return {
      success: true,
      processedProducts: boundedTasks.length,
      imagesImportedCount,
      duplicatesSkippedCount,
      failures,
      retryTasks,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "외부 이미지 수집 처리 중 오류가 발생했습니다.",
      processedProducts: 0,
      imagesImportedCount: 0,
      duplicatesSkippedCount: 0,
      failures: [],
      retryTasks: tasks,
    };
  }
}

export async function adminGenerateCombinedBulkErrorReportAction(params: {
  rejectedRows: BulkRejectedRowItem[];
  mediaFailures: BulkMediaFailureItem[];
}): Promise<{
  success: boolean;
  base64?: string;
  fileName?: string;
  error?: string;
}> {
  try {
    await requireAdminBulkImportAuth();
    const buf = await generateBulkImportErrorBuffer(
      params.rejectedRows ?? [],
      params.mediaFailures ?? []
    );
    const ts = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    return {
      success: true,
      base64: buf.toString("base64"),
      fileName: `KSN_Admin_Bulk_Import_Report_${ts}.xlsx`,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "오류 리포트 Excel 생성에 실패했습니다.",
    };
  }
}

export async function adminDownloadAnnotatedErrorWorkbookAction(
  formData: FormData
): Promise<{
  success: boolean;
  base64?: string;
  fileName?: string;
  error?: string;
}> {
  try {
    await requireAdminBulkImportAuth();
    const file = formData.get("file");

    if (!file || !(file instanceof File)) {
      return {
        success: false,
        error: "원본 Excel 파일 정보를 찾을 수 없습니다. 파일을 다시 선택해 주세요.",
      };
    }

    if (file.size > BULK_IMPORT_MAX_FILE_BYTES) {
      return {
        success: false,
        error: "파일 크기가 허용 한도(10 MB)를 초과했습니다.",
      };
    }

    const isV1 = isComplianceV1Enabled();
    const refData = await loadAdminBulkValidationReferenceData(isV1);
    const arrayBuffer = await file.arrayBuffer();

    const preview = parseAndValidateBulkProductWorkbook({
      fileName: file.name,
      buffer: new Uint8Array(arrayBuffer),
      companyBrands: refData.brands,
      allCategories: refData.categories,
      commonAttributes: refData.commonAttributes,
      manufacturingFacilities: refData.manufacturingFacilities,
      existingCompanySkus: new Set<string>(),
      existingSkusByCompany: refData.existingSkusByCompany,
      existingUpcs: refData.existingUpcs,
      existingEans: refData.existingEans,
      isComplianceV1: isV1,
      mode: "admin",
    });

    if (!preview.success || !preview.rows) {
      return {
        success: false,
        error: preview.error || "원본 Excel 데이터를 검증하지 못했습니다.",
      };
    }

    const buf = await generateAnnotatedErrorWorkbookBuffer({
      brands: refData.brands,
      categories: refData.categories,
      commonAttributes: refData.commonAttributes,
      manufacturingFacilities: refData.manufacturingFacilities,
      isComplianceV1: isV1,
      preview,
    });

    const ts = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    const safeStem = file.name
      .replace(/\.xlsx$/i, "")
      .replace(/[^a-zA-Z0-9가-힣_-]+/g, "_")
      .replace(/^_+|_+$/g, "")
      .slice(0, 48);

    return {
      success: true,
      base64: buf.toString("base64"),
      fileName: `${safeStem || "KSN_Admin_Product_Upload"}_오류표시_${ts}.xlsx`,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "오류 표시 Excel 생성 중 예기치 않은 오류가 발생했습니다.",
    };
  }
}
