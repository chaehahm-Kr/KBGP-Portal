"use server";

/**
 * Brand Marketing Excel Bulk Import — Authorized Server Actions
 * Task ID: KSN-BM-BULK-001
 *
 * Every action enforces server-side Brand Marketing Admin authorization via requireBrandStaffPermission.
 * Zero company/contact/brand rows are persisted during upload, preview, or revalidation.
 */

import crypto from "crypto";
import { revalidatePath } from "next/cache";
import { createAdminClient } from "@/lib/supabase/admin";
import { requireBrandStaffPermission } from "./actions";
import {
  BM_BULK_MAX_FILE_BYTES,
  type BmBulkImportHistoryItem,
  type BmBulkRegistrationResult,
  type BmBulkRowExecutionOutcome,
  type BmBulkUploadPreviewResult,
  type BmBulkValidationSummary,
  type BmStagedCompanyRow,
} from "./bulk-import-types";
import {
  parseBrandMarketingWorkbook,
  validateAndMatchStagedRows,
} from "./bulk-import-validator";
import {
  executeBulkRegistration,
  listBulkImportHistory,
  loadExistingSourcingDbIndex,
} from "./bulk-import-service";
import {
  generateErrorRowsWorkbookBuffer,
  generateImportReportWorkbookBuffer,
} from "./bulk-import-template";

function getBulkSupabaseClient() {
  return createAdminClient();
}

/**
 * Stage 1 & 2: Upload .xlsx file, parse safely, validate all rows, and run live DB duplicate matching.
 * Persists ZERO company/contact/brand records.
 */
export async function uploadAndValidateBulkExcelAction(
  formData: FormData
): Promise<BmBulkUploadPreviewResult> {
  try {
    await requireBrandStaffPermission("create");

    const file = formData.get("file");
    if (!file || !(file instanceof File)) {
      return { success: false, error: "업로드할 .xlsx 엑셀 파일을 선택해 주세요." };
    }

    const fileName = (file.name || "").trim();
    if (!fileName.toLowerCase().endsWith(".xlsx")) {
      return {
        success: false,
        error: "지원하지 않는 파일 형식입니다. 매크로가 없는 .xlsx 파일만 업로드할 수 있습니다.",
      };
    }

    if (file.size <= 0) {
      return { success: false, error: "비어 있는 파일입니다." };
    }

    if (file.size > BM_BULK_MAX_FILE_BYTES) {
      return {
        success: false,
        error: `파일 크기가 최대 한도(${Math.round(BM_BULK_MAX_FILE_BYTES / (1024 * 1024))}MB)를 초과했습니다.`,
      };
    }

    const buffer = Buffer.from(await file.arrayBuffer());
    const parsed = parseBrandMarketingWorkbook(buffer);

    const supabase = getBulkSupabaseClient();
    const dbIndex = await loadExistingSourcingDbIndex(supabase);

    const { rows, summary } = validateAndMatchStagedRows(parsed.rows, dbIndex, {
      preserveSelection: false,
      skippedSampleRows: parsed.skippedSampleRows,
      orphanContacts: parsed.orphanContacts,
      orphanBrands: parsed.orphanBrands,
    });

    return {
      success: true,
      fileName,
      fileSize: file.size,
      previewToken: crypto.randomUUID(),
      previewedAt: new Date().toISOString(),
      rows,
      summary,
    };
  } catch (err: any) {
    console.error("[uploadAndValidateBulkExcelAction] failed:", err?.message || err);
    return {
      success: false,
      error: err?.message || "엑셀 파일 분석 및 검증 중 오류가 발생했습니다.",
    };
  }
}

/**
 * Stage 3: Server-side canonical revalidation after ANY inline edit, duplicate resolution, or exclude/restore.
 * Modifies staging state only — NEVER writes to the live Brand List.
 */
export async function revalidateBulkStagedRowsAction(
  rows: BmStagedCompanyRow[],
  meta?: { skippedSampleRows?: number }
): Promise<{
  success: boolean;
  rows?: BmStagedCompanyRow[];
  summary?: BmBulkValidationSummary;
  error?: string;
}> {
  try {
    await requireBrandStaffPermission("create");

    if (!Array.isArray(rows)) {
      return { success: false, error: "유효하지 않은 스테이징 데이터입니다." };
    }

    const supabase = getBulkSupabaseClient();
    const dbIndex = await loadExistingSourcingDbIndex(supabase);

    const result = validateAndMatchStagedRows(rows, dbIndex, {
      preserveSelection: true,
      skippedSampleRows: meta?.skippedSampleRows ?? 0,
    });

    return {
      success: true,
      rows: result.rows,
      summary: result.summary,
    };
  } catch (err: any) {
    console.error("[revalidateBulkStagedRowsAction] failed:", err?.message || err);
    return {
      success: false,
      error: err?.message || "재검증 중 오류가 발생했습니다.",
    };
  }
}

/**
 * Stage 4: Final confirmed bulk registration into existing Brand List (sourcing_* tables).
 * Re-checks authorization, re-validates against live DB, prevents duplicate submission,
 * and logs Import History into staff_audit_logs.
 */
export async function executeBulkImportRegistrationAction(input: {
  rows: BmStagedCompanyRow[];
  fileName: string;
  idempotencyKey: string;
}): Promise<BmBulkRegistrationResult> {
  try {
    const staff = await requireBrandStaffPermission("create");
    const hasEditPerm = staff.isSuperAdmin || staff.hasPermission("applications", "edit") || staff.hasPermission("products", "edit");

    // If any selected row updates an existing company, enforce edit permission as well
    const hasExistingUpdate = (input.rows || []).some(
      (r) =>
        r.selected &&
        !r.excluded &&
        (r.resolutionAction === "ENRICH_EXISTING" || r.resolutionAction === "EXPLICIT_FIELD_UPDATE")
    );
    if (hasExistingUpdate && !hasEditPerm) {
      throw new Error("[SECURITY] 기존 회사 정보를 업데이트하려면 편집(edit) 권한이 필요합니다.");
    }

    const supabase = getBulkSupabaseClient();
    const result = await executeBulkRegistration(
      input.rows,
      {
        fileName: input.fileName || "bulk-import.xlsx",
        idempotencyKey: input.idempotencyKey,
      },
      {
        userId: staff.session.userId || staff.staffId,
        email: staff.email || "admin@kselectnetwork.com",
        name: staff.name || staff.email || "Admin",
      },
      supabase
    );

    revalidatePath("/admin/brand-marketing");
    return result;
  } catch (err: any) {
    console.error("[executeBulkImportRegistrationAction] failed:", err?.message || err);
    return {
      success: false,
      error: err?.message || "최종 등록 실행 중 오류가 발생했습니다.",
      importId: "",
      idempotencyKey: input.idempotencyKey || "",
      fileName: input.fileName || "",
      importedAt: new Date().toISOString(),
      importedBy: "",
      counts: {
        uploadedCompanies: input.rows?.length || 0,
        newCompaniesCreated: 0,
        existingCompaniesUpdated: 0,
        newContactsAdded: 0,
        newBrandsAdded: 0,
        duplicatesSkipped: 0,
        excludedRows: 0,
        validationErrors: 0,
        persistenceFailures: 0,
        finalSuccessfulCompanies: 0,
      },
      outcomes: [],
    };
  }
}

/**
 * Lists recent Brand Marketing Excel Bulk Import History records.
 */
export async function listBulkImportHistoryAction(): Promise<{
  success: boolean;
  history?: BmBulkImportHistoryItem[];
  error?: string;
}> {
  try {
    await requireBrandStaffPermission("view");
    const supabase = getBulkSupabaseClient();
    const history = await listBulkImportHistory(supabase, 30);
    return { success: true, history };
  } catch (err: any) {
    return { success: false, error: err?.message || "업로드 이력을 불러오지 못했습니다." };
  }
}

/**
 * Generates downloadable Import Report (.xlsx) as base64 payload.
 */
export async function downloadBulkImportReportAction(
  result: BmBulkRegistrationResult
): Promise<{ success: boolean; base64?: string; fileName?: string; error?: string }> {
  try {
    await requireBrandStaffPermission("view");
    const buf = await generateImportReportWorkbookBuffer(result);
    return {
      success: true,
      base64: buf.toString("base64"),
      fileName: `KSelect_Brand_Import_Report_${result.importId || Date.now()}.xlsx`,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || "리포트 파일 생성 실패" };
  }
}

/**
 * Generates downloadable Error / Unregistered Rows (.xlsx) as base64 payload.
 */
export async function downloadBulkImportErrorsAction(
  items: Array<{
    excelRowNumber: number;
    status: string;
    reason: string;
    row?: Partial<BmStagedCompanyRow>;
    outcome?: BmBulkRowExecutionOutcome;
  }>
): Promise<{ success: boolean; base64?: string; fileName?: string; error?: string }> {
  try {
    await requireBrandStaffPermission("view");
    const buf = await generateErrorRowsWorkbookBuffer(items);
    return {
      success: true,
      base64: buf.toString("base64"),
      fileName: `KSelect_Brand_Import_Unregistered_Rows_${Date.now()}.xlsx`,
    };
  } catch (err: any) {
    return { success: false, error: err?.message || "오류 행 엑셀 생성 실패" };
  }
}
