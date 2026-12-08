"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  BM_GRADE_OPTIONS,
  BM_WORKFLOW_STATUS_OPTIONS,
  type BmBulkImportHistoryItem,
  type BmBulkRegistrationResult,
  type BmBulkRowClassification,
  type BmBulkValidationSummary,
  type BmStagedBrand,
  type BmStagedCompanyRow,
  type BmStagedContact,
} from "@/lib/brand-sourcing/bulk-import-types";
import {
  COMPANY_TYPE_OPTIONS,
  COMPANY_TYPE_SHORT_LABELS,
  PRIMARY_PRODUCT_CATEGORY_OPTIONS,
  type BusinessType,
  type PrimaryProductCategory,
} from "@/lib/brand-sourcing/types";
import {
  downloadBulkImportErrorsAction,
  downloadBulkImportReportAction,
  executeBulkImportRegistrationAction,
  listBulkImportHistoryAction,
  revalidateBulkStagedRowsAction,
  uploadAndValidateBulkExcelAction,
} from "@/lib/brand-sourcing/bulk-import-actions";

export interface ExcelBulkImportWorkspaceProps {
  onGoToBrandList: () => void;
  initialShowHistory?: boolean;
}

const CLASSIFICATION_META: Record<
  BmBulkRowClassification,
  { label: string; short: string; badgeClass: string }
> = {
  NEW: {
    label: "신규 등록",
    short: "NEW",
    badgeClass: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800",
  },
  UPDATE: {
    label: "정보 보완",
    short: "UPDATE",
    badgeClass: "bg-blue-100 text-blue-800 dark:bg-blue-950/60 dark:text-blue-300 border-blue-200 dark:border-blue-800",
  },
  DUPLICATE: {
    label: "중복 데이터",
    short: "DUPLICATE",
    badgeClass: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300 border-amber-200 dark:border-amber-800",
  },
  REVIEW_REQUIRED: {
    label: "확인 필요",
    short: "REVIEW_REQUIRED",
    badgeClass: "bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300 border-purple-200 dark:border-purple-800",
  },
  ERROR: {
    label: "입력 오류",
    short: "ERROR",
    badgeClass: "bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300 border-red-200 dark:border-red-800",
  },
  EXCLUDED: {
    label: "등록 제외",
    short: "EXCLUDED",
    badgeClass: "bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-400 border-zinc-300 dark:border-zinc-700",
  },
};

const COMPARE_FIELD_LABELS: Record<string, string> = {
  companyNameEn: "영문 회사명",
  businessRegistrationNo: "사업자등록번호",
  representative: "대표자명",
  legalAddress: "회사 주소",
  companyPhone: "대표 전화번호",
  corporateDescription: "회사 소개",
  officialWebsite: "공식 웹사이트",
  grade: "평가 등급 (Grade)",
  workflowStatus: "검토 상태 (Status)",
  companyTypes: "회사 유형",
  primaryProductCategories: "주력 상품 분야",
  internalNotes: "내부 메모",
};

function triggerBase64Download(base64: string, fileName: string) {
  const byteChars = atob(base64);
  const bytes = new Uint8Array(byteChars.length);
  for (let i = 0; i < byteChars.length; i++) {
    bytes[i] = byteChars.charCodeAt(i);
  }
  const blob = new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export function ExcelBulkImportWorkspace({
  onGoToBrandList,
  initialShowHistory = false,
}: ExcelBulkImportWorkspaceProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Stage 1: Upload state
  const [fileName, setFileName] = useState<string>("");
  const [isUploading, setIsUploading] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [skippedSampleRows, setSkippedSampleRows] = useState(0);

  // Stage 2 & 3: Staged rows & Review state
  const [rows, setRows] = useState<BmStagedCompanyRow[]>([]);
  const [summary, setSummary] = useState<BmBulkValidationSummary | null>(null);
  const [isRevalidating, setIsRevalidating] = useState(false);

  // Review Table filters & pagination
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"ALL" | BmBulkRowClassification>("ALL");
  const [page, setPage] = useState(1);
  const pageSize = 25;

  // Modals: Edit, Duplicate Compare, Bulk Exclude Confirm, Final Confirm
  const [editingRow, setEditingRow] = useState<BmStagedCompanyRow | null>(null);
  const [comparingRow, setComparingRow] = useState<BmStagedCompanyRow | null>(null);
  const [compareResolution, setCompareResolution] = useState<
    "ENRICH_EXISTING" | "EXPLICIT_FIELD_UPDATE" | "CREATE_SEPARATE" | "EXCLUDE"
  >("ENRICH_EXISTING");
  const [compareTargetId, setCompareTargetId] = useState<string>("");
  const [compareApprovedFields, setCompareApprovedFields] = useState<string[]>([]);
  const [compareSeparateConfirm, setCompareSeparateConfirm] = useState(false);
  const [compareSeparateReason, setCompareSeparateReason] = useState("");

  const [showBulkExcludeConfirm, setShowBulkExcludeConfirm] = useState(false);
  const [showFinalConfirm, setShowFinalConfirm] = useState(false);
  const [confirmIdempotencyKey, setConfirmIdempotencyKey] = useState<string>("");
  const [isExecuting, setIsExecuting] = useState(false);

  // Stage 4: Registration Results
  const [registrationResult, setRegistrationResult] = useState<BmBulkRegistrationResult | null>(null);
  const [isDownloadingReport, setIsDownloadingReport] = useState(false);

  // Import History drawer
  const [showHistory, setShowHistory] = useState(initialShowHistory);
  const [historyItems, setHistoryItems] = useState<BmBulkImportHistoryItem[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);

  const loadHistory = async () => {
    setIsLoadingHistory(true);
    try {
      const res = await listBulkImportHistoryAction();
      if (res.success && res.history) {
        setHistoryItems(res.history);
      }
    } finally {
      setIsLoadingHistory(false);
    }
  };

  useEffect(() => {
    if (showHistory) {
      loadHistory();
    }
  }, [showHistory]);

  // Derived filtered rows
  const filteredRows = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return rows.filter((r) => {
      if (statusFilter !== "ALL" && r.classification !== statusFilter) return false;
      if (!q) return true;
      return (
        r.companyName.toLowerCase().includes(q) ||
        r.companyNameEn.toLowerCase().includes(q) ||
        r.contactEmail.toLowerCase().includes(q) ||
        r.companyReference.toLowerCase().includes(q) ||
        r.duplicateSummary.toLowerCase().includes(q) ||
        r.brands.some((b) => b.nameKr.toLowerCase().includes(q) || b.nameEn.toLowerCase().includes(q))
      );
    });
  }, [rows, searchQuery, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredRows.length / pageSize));
  const safePage = Math.min(page, totalPages);
  const pageRows = useMemo(
    () => filteredRows.slice((safePage - 1) * pageSize, safePage * pageSize),
    [filteredRows, safePage]
  );

  // Selection metrics
  const eligibleRows = useMemo(() => rows.filter((r) => r.eligible && !r.excluded), [rows]);
  const selectedRows = useMemo(() => rows.filter((r) => r.selected && r.eligible && !r.excluded), [rows]);
  const excludedRows = useMemo(() => rows.filter((r) => r.excluded || r.classification === "EXCLUDED"), [rows]);

  // Pre-commit confirmation counts
  const confirmStats = useMemo(() => {
    let selectedNew = 0;
    let selectedUpdates = 0;
    let contactsToAdd = 0;
    let brandsToAdd = 0;
    let unresolved = 0;

    for (const r of rows) {
      if (r.excluded || r.classification === "EXCLUDED") continue;
      if (r.selected && r.eligible) {
        if (r.resolutionAction === "ENRICH_EXISTING" || r.resolutionAction === "EXPLICIT_FIELD_UPDATE") {
          selectedUpdates++;
        } else {
          selectedNew++;
        }
        contactsToAdd += 1 + r.additionalContacts.length;
        brandsToAdd += r.brands.length;
      } else {
        unresolved++;
      }
    }

    return {
      selectedNew,
      selectedUpdates,
      contactsToAdd,
      brandsToAdd,
      excluded: excludedRows.length,
      unresolved,
    };
  }, [rows, excludedRows.length]);

  const handleFileUpload = async (file: File) => {
    setUploadError(null);
    setRegistrationResult(null);
    setIsUploading(true);
    try {
      const fd = new FormData();
      fd.append("file", file);
      const res = await uploadAndValidateBulkExcelAction(fd);
      if (!res.success || !res.rows || !res.summary) {
        setUploadError(res.error || "파일 검증에 실패했습니다.");
        setRows([]);
        setSummary(null);
        return;
      }
      setFileName(res.fileName || file.name);
      setRows(res.rows);
      setSummary(res.summary);
      setSkippedSampleRows(res.summary.skippedSampleRows || 0);
      setPage(1);
      setStatusFilter("ALL");
      setSearchQuery("");
    } catch (err: any) {
      setUploadError(err?.message || "업로드 중 오류가 발생했습니다.");
    } finally {
      setIsUploading(false);
    }
  };

  const syncRevalidate = async (nextRows: BmStagedCompanyRow[]) => {
    setIsRevalidating(true);
    try {
      const res = await revalidateBulkStagedRowsAction(nextRows, { skippedSampleRows });
      if (res.success && res.rows && res.summary) {
        setRows(res.rows);
        setSummary(res.summary);
      } else if (res.error) {
        setUploadError(res.error);
      }
    } finally {
      setIsRevalidating(false);
    }
  };

  const toggleRowSelection = (rowId: string) => {
    setRows((prev) =>
      prev.map((r) =>
        r.rowId === rowId && r.eligible && !r.excluded ? { ...r, selected: !r.selected } : r
      )
    );
  };

  const selectCurrentPageEligible = () => {
    const pageIds = new Set(pageRows.filter((r) => r.eligible && !r.excluded).map((r) => r.rowId));
    setRows((prev) => prev.map((r) => (pageIds.has(r.rowId) ? { ...r, selected: true } : r)));
  };

  const selectAllEligibleAcrossPages = () => {
    setRows((prev) => prev.map((r) => (r.eligible && !r.excluded ? { ...r, selected: true } : r)));
  };

  const clearSelection = () => {
    setRows((prev) => prev.map((r) => ({ ...r, selected: false })));
  };

  const handleToggleExcludeSingle = async (rowId: string, exclude: boolean) => {
    const next = rows.map((r) => {
      if (r.rowId !== rowId) return r;
      return {
        ...r,
        excluded: exclude,
        selected: exclude ? false : r.selected,
        resolutionAction: exclude ? ("EXCLUDE" as const) : ("CREATE_NEW" as const),
      };
    });
    await syncRevalidate(next);
  };

  const handleConfirmBulkExclude = async () => {
    const selectedIds = new Set(selectedRows.map((r) => r.rowId));
    const next = rows.map((r) =>
      selectedIds.has(r.rowId)
        ? { ...r, excluded: true, selected: false, resolutionAction: "EXCLUDE" as const }
        : r
    );
    setShowBulkExcludeConfirm(false);
    await syncRevalidate(next);
  };

  const handleRestoreAllExcluded = async () => {
    const next = rows.map((r) =>
      r.excluded
        ? { ...r, excluded: false, resolutionAction: "CREATE_NEW" as const }
        : r
    );
    await syncRevalidate(next);
  };

  const openCompareModal = (row: BmStagedCompanyRow) => {
    setComparingRow(row);
    const defaultTarget = row.targetExistingCompanyId || row.existingMatches[0]?.existingCompanyId || "";
    setCompareTargetId(defaultTarget);
    setCompareResolution(
      row.resolutionAction === "EXPLICIT_FIELD_UPDATE"
        ? "EXPLICIT_FIELD_UPDATE"
        : row.resolutionAction === "CREATE_SEPARATE"
        ? "CREATE_SEPARATE"
        : row.resolutionAction === "EXCLUDE"
        ? "EXCLUDE"
        : "ENRICH_EXISTING"
    );
    setCompareApprovedFields(row.approvedUpdateFields || []);
    setCompareSeparateConfirm(Boolean(row.separateCompanyConfirmed));
    setCompareSeparateReason(row.separateCompanyReason || "");
  };

  const handleApplyCompareResolution = async () => {
    if (!comparingRow) return;
    if (compareResolution === "CREATE_SEPARATE" && !compareSeparateConfirm) {
      return;
    }
    const next = rows.map((r) => {
      if (r.rowId !== comparingRow.rowId) return r;
      return {
        ...r,
        excluded: compareResolution === "EXCLUDE",
        resolutionAction: compareResolution,
        targetExistingCompanyId:
          compareResolution === "ENRICH_EXISTING" || compareResolution === "EXPLICIT_FIELD_UPDATE"
            ? compareTargetId || r.existingMatches[0]?.existingCompanyId || null
            : null,
        approvedUpdateFields: compareResolution === "EXPLICIT_FIELD_UPDATE" ? compareApprovedFields : [],
        separateCompanyConfirmed: compareResolution === "CREATE_SEPARATE" ? compareSeparateConfirm : false,
        separateCompanyReason: compareResolution === "CREATE_SEPARATE" ? compareSeparateReason : "",
        selected: compareResolution !== "EXCLUDE",
      };
    });
    setComparingRow(null);
    await syncRevalidate(next);
  };

  const handleSaveEditModal = async () => {
    if (!editingRow) return;
    // Clear rawInputs so server revalidation evaluates the edited structured values cleanly
    const cleanedRow: BmStagedCompanyRow = {
      ...editingRow,
      rawInputs: undefined,
      selected: !editingRow.excluded,
    };
    const next = rows.map((r) => (r.rowId === cleanedRow.rowId ? cleanedRow : r));
    setEditingRow(null);
    await syncRevalidate(next);
  };

  const openFinalConfirmModal = () => {
    const key =
      typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
        ? crypto.randomUUID()
        : `bm-bulk-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    setConfirmIdempotencyKey(key);
    setShowFinalConfirm(true);
  };

  const handleExecuteFinalRegistration = async () => {
    if (isExecuting) return;
    setIsExecuting(true);
    setUploadError(null);
    try {
      const res = await executeBulkImportRegistrationAction({
        rows,
        fileName: fileName || "brand-marketing-bulk.xlsx",
        idempotencyKey: confirmIdempotencyKey,
      });
      setShowFinalConfirm(false);
      if (!res.success && res.error) {
        setUploadError(res.error);
        return;
      }
      setRegistrationResult(res);
      if (showHistory) {
        loadHistory();
      }
    } catch (err: any) {
      setUploadError(err?.message || "최종 등록 실행 중 오류가 발생했습니다.");
      setShowFinalConfirm(false);
    } finally {
      setIsExecuting(false);
    }
  };

  const handleDownloadReport = async () => {
    if (!registrationResult) return;
    setIsDownloadingReport(true);
    try {
      const res = await downloadBulkImportReportAction(registrationResult);
      if (res.success && res.base64 && res.fileName) {
        triggerBase64Download(res.base64, res.fileName);
      }
    } finally {
      setIsDownloadingReport(false);
    }
  };

  const handleDownloadErrorRows = async () => {
    setIsDownloadingReport(true);
    try {
      const items = registrationResult
        ? registrationResult.outcomes
            .filter((o) => o.status === "FAILED" || o.status === "SKIPPED" || o.status === "EXCLUDED")
            .map((o) => ({
              excelRowNumber: o.excelRowNumber,
              status: o.status,
              reason: o.reason || o.status,
              outcome: o,
              row: o.originalRow,
            }))
        : rows
            .filter((r) => !r.eligible || r.excluded)
            .map((r) => ({
              excelRowNumber: r.excelRowNumber,
              status: r.classification,
              reason:
                r.issues.map((i) => i.message).join("; ") ||
                r.duplicateSummary ||
                (r.excluded ? "제외됨" : "미해결"),
              row: r,
            }));

      const res = await downloadBulkImportErrorsAction(items);
      if (res.success && res.base64 && res.fileName) {
        triggerBase64Download(res.base64, res.fileName);
      }
    } finally {
      setIsDownloadingReport(false);
    }
  };

  const resetWorkspace = () => {
    setFileName("");
    setRows([]);
    setSummary(null);
    setUploadError(null);
    setRegistrationResult(null);
    setSkippedSampleRows(0);
    setSearchQuery("");
    setStatusFilter("ALL");
    setPage(1);
    if (fileInputRef.current) fileInputRef.current.value = "";
  };

  const activeCompareMatch = useMemo(() => {
    if (!comparingRow) return null;
    return (
      comparingRow.existingMatches.find((m) => m.existingCompanyId === compareTargetId) ||
      comparingRow.existingMatches[0] ||
      null
    );
  }, [comparingRow, compareTargetId]);

  return (
    <div className="space-y-4">
      {/* Top Action Bar */}
      <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-800 p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
              엑셀 대량 등록 워크스페이스 (Excel Bulk Import &amp; Review)
            </h3>
            <span className="text-[10px] font-semibold px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              최대 1,000개 회사
            </span>
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
            템플릿 다운로드 → 엑셀 업로드 → 검증 · 화면 내 수정 · 중복 해결 · 행 제외 → 최종 등록 확정 (자동 이메일 발송 없음)
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/admin/brand-marketing/bulk-template"
            download="KSelect_Brand_Marketing_Bulk_Import_Template.xlsx"
            className="px-3 py-1.5 text-xs font-semibold rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-800 dark:text-zinc-100 hover:bg-zinc-50 dark:hover:bg-zinc-800 transition-colors"
          >
            📥 Excel Template Download
          </a>
          <button
            type="button"
            onClick={() => setShowHistory((prev) => !prev)}
            className={`px-3 py-1.5 text-xs font-semibold rounded border transition-colors cursor-pointer ${
              showHistory
                ? "bg-zinc-900 text-white border-zinc-900 dark:bg-zinc-100 dark:text-zinc-900"
                : "border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-800 dark:text-zinc-100 hover:bg-zinc-50 dark:hover:bg-zinc-800"
            }`}
          >
            🕒 Import History
          </button>
          {(rows.length > 0 || registrationResult) && (
            <button
              type="button"
              onClick={resetWorkspace}
              className="px-3 py-1.5 text-xs font-medium rounded border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            >
              새 파일 업로드
            </button>
          )}
        </div>
      </div>

      {/* Import History Panel */}
      {showHistory && (
        <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-800 p-4 shadow-xs space-y-3">
          <div className="flex items-center justify-between">
            <h4 className="text-xs font-bold text-zinc-900 dark:text-zinc-100">
              최근 엑셀 대량 등록 이력 (Import History)
            </h4>
            <button
              type="button"
              onClick={loadHistory}
              className="text-xs text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 cursor-pointer"
            >
              새로고침
            </button>
          </div>

          {isLoadingHistory ? (
            <p className="text-xs text-zinc-500 py-4">이력을 불러오는 중...</p>
          ) : historyItems.length === 0 ? (
            <p className="text-xs text-zinc-500 py-4">기록된 엑셀 대량 등록 이력이 없습니다.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="border-b border-zinc-200 dark:border-zinc-800 text-left text-[11px] text-zinc-500">
                    <th className="py-2 pr-3">Import ID</th>
                    <th className="py-2 pr-3">파일명</th>
                    <th className="py-2 pr-3">실행자</th>
                    <th className="py-2 pr-3">일시</th>
                    <th className="py-2 pr-3">상태</th>
                    <th className="py-2 pr-3 text-right">신규</th>
                    <th className="py-2 pr-3 text-right">보완</th>
                    <th className="py-2 pr-3 text-right">담당자+</th>
                    <th className="py-2 pr-3 text-right">브랜드+</th>
                    <th className="py-2 text-right">제외/실패</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {historyItems.map((h) => (
                    <tr key={h.importId} className="text-zinc-700 dark:text-zinc-300">
                      <td className="py-2 pr-3 font-mono text-[11px]">{h.importId}</td>
                      <td className="py-2 pr-3 max-w-[200px] truncate">{h.fileName}</td>
                      <td className="py-2 pr-3">{h.importedByName || h.importedBy}</td>
                      <td className="py-2 pr-3 whitespace-nowrap">
                        {new Date(h.importedAt).toLocaleString()}
                      </td>
                      <td className="py-2 pr-3">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            h.status === "COMPLETED"
                              ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : h.status === "PARTIAL"
                              ? "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                              : "bg-red-100 text-red-800 dark:bg-red-950/60 dark:text-red-300"
                          }`}
                        >
                          {h.status}
                        </span>
                      </td>
                      <td className="py-2 pr-3 text-right font-semibold text-emerald-700 dark:text-emerald-400">
                        {h.counts.newCompaniesCreated}
                      </td>
                      <td className="py-2 pr-3 text-right font-semibold text-blue-700 dark:text-blue-400">
                        {h.counts.existingCompaniesUpdated}
                      </td>
                      <td className="py-2 pr-3 text-right">{h.counts.newContactsAdded}</td>
                      <td className="py-2 pr-3 text-right">{h.counts.newBrandsAdded}</td>
                      <td className="py-2 text-right text-zinc-500">
                        {h.counts.excludedRows + h.counts.duplicatesSkipped} / {h.counts.persistenceFailures}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* Error Banner */}
      {uploadError && (
        <div className="rounded-lg border border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/40 p-3 text-xs text-red-800 dark:text-red-200 flex items-center justify-between gap-2">
          <span>⚠️ {uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="text-red-600 dark:text-red-300 font-semibold cursor-pointer"
          >
            닫기
          </button>
        </div>
      )}

      {/* STAGE 4: REGISTRATION RESULTS */}
      {registrationResult && (
        <div className="bg-white dark:bg-zinc-900 rounded-lg border border-emerald-300 dark:border-emerald-800 p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 dark:border-zinc-800 pb-3">
            <div>
              <h4 className="text-sm font-bold text-emerald-800 dark:text-emerald-300">
                ✅ 엑셀 대량 등록 완료 (Import ID: {registrationResult.importId})
              </h4>
              <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-0.5">
                파일: {registrationResult.fileName} · 실행자: {registrationResult.importedBy} · 이메일 자동 발송 없음
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={onGoToBrandList}
                className="px-3.5 py-1.5 text-xs font-semibold rounded bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 hover:opacity-90 cursor-pointer"
              >
                Brand List로 이동 →
              </button>
              <button
                type="button"
                disabled={isDownloadingReport}
                onClick={handleDownloadReport}
                className="px-3 py-1.5 text-xs font-semibold rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-800 dark:text-zinc-100 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
              >
                📄 Download Import Report
              </button>
              {registrationResult.counts.duplicatesSkipped +
                registrationResult.counts.excludedRows +
                registrationResult.counts.validationErrors +
                registrationResult.counts.persistenceFailures >
                0 && (
                <button
                  type="button"
                  disabled={isDownloadingReport}
                  onClick={handleDownloadErrorRows}
                  className="px-3 py-1.5 text-xs font-semibold rounded border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/40 text-amber-800 dark:text-amber-200 hover:bg-amber-100 cursor-pointer"
                >
                  ⚠️ Download Error / Unregistered Rows
                </button>
              )}
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">원본 업로드 회사</div>
              <div className="text-lg font-bold text-zinc-900 dark:text-zinc-100">{registrationResult.counts.uploadedCompanies}</div>
            </div>
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900">
              <div className="text-[11px] text-emerald-700 dark:text-emerald-300">신규 등록 회사</div>
              <div className="text-lg font-bold text-emerald-800 dark:text-emerald-200">{registrationResult.counts.newCompaniesCreated}</div>
            </div>
            <div className="p-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900">
              <div className="text-[11px] text-blue-700 dark:text-blue-300">기존 보완/업데이트</div>
              <div className="text-lg font-bold text-blue-800 dark:text-blue-200">{registrationResult.counts.existingCompaniesUpdated}</div>
            </div>
            <div className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">추가 담당자 / 브랜드</div>
              <div className="text-lg font-bold text-zinc-900 dark:text-zinc-100">
                {registrationResult.counts.newContactsAdded} / {registrationResult.counts.newBrandsAdded}
              </div>
            </div>
            <div className="p-3 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
              <div className="text-[11px] text-zinc-500">건너뜀 · 제외 · 오류 · 실패</div>
              <div className="text-sm font-bold text-zinc-800 dark:text-zinc-200 mt-1">
                {registrationResult.counts.duplicatesSkipped} · {registrationResult.counts.excludedRows} ·{" "}
                {registrationResult.counts.validationErrors} · {registrationResult.counts.persistenceFailures}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* STAGE 1: UPLOAD DROPZONE (when no rows loaded yet) */}
      {rows.length === 0 && !registrationResult && (
        <div
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            const f = e.dataTransfer.files?.[0];
            if (f) handleFileUpload(f);
          }}
          className="bg-white dark:bg-zinc-900 rounded-lg border-2 border-dashed border-zinc-300 dark:border-zinc-700 p-10 text-center space-y-3"
        >
          <div className="text-3xl">📊</div>
          <div className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
            Brand Marketing 엑셀 파일(.xlsx)을 드래그하거나 선택해 업로드하세요
          </div>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 max-w-xl mx-auto">
            업로드 단계에서는 DB에 저장되지 않습니다. 모든 행의 입력값·중복 여부를 검증한 뒤 화면에서 직접 수정·비교·제외 후 최종 등록할 수 있습니다.
            (최대 1,000개 회사 · 10MB 이하 · [SAMPLE] 행 자동 건너뛰기)
          </p>
          <div className="pt-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleFileUpload(f);
              }}
            />
            <button
              type="button"
              disabled={isUploading}
              onClick={() => fileInputRef.current?.click()}
              className="px-4 py-2 text-xs font-semibold rounded bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 hover:opacity-90 disabled:opacity-50 cursor-pointer"
            >
              {isUploading ? "엑셀 분석 및 중복 검증 중..." : "엑셀 파일 선택 (.xlsx)"}
            </button>
          </div>
        </div>
      )}

      {/* STAGE 2 & 3: VALIDATION SUMMARY & REVIEW TABLE */}
      {rows.length > 0 && !registrationResult && summary && (
        <div className="space-y-4">
          {/* Summary KPI Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
            {(["NEW", "UPDATE", "DUPLICATE", "REVIEW_REQUIRED", "ERROR", "EXCLUDED"] as BmBulkRowClassification[]).map(
              (cls) => {
                const meta = CLASSIFICATION_META[cls];
                const isActive = statusFilter === cls;
                return (
                  <button
                    key={cls}
                    type="button"
                    onClick={() => {
                      setStatusFilter(isActive ? "ALL" : cls);
                      setPage(1);
                    }}
                    className={`p-3 rounded-lg border text-left transition-all cursor-pointer ${
                      isActive
                        ? "ring-2 ring-zinc-900 dark:ring-zinc-100 border-zinc-900 dark:border-zinc-100 bg-white dark:bg-zinc-900"
                        : "border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 hover:border-zinc-400"
                    }`}
                  >
                    <div className="flex items-center justify-between">
                      <span className={`text-[10px] font-bold px-1.5 py-0.5 rounded border ${meta.badgeClass}`}>
                        {meta.label}
                      </span>
                      <span className="text-base font-bold text-zinc-900 dark:text-zinc-100">
                        {summary.counts[cls]}
                      </span>
                    </div>
                  </button>
                );
              }
            )}
          </div>

          {/* Info strip for skipped sample rows or orphan child issues */}
          {(skippedSampleRows > 0 || summary.orphanContacts.length > 0 || summary.orphanBrands.length > 0) && (
            <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 rounded-lg p-3 text-xs text-amber-900 dark:text-amber-200 space-y-1">
              {skippedSampleRows > 0 && (
                <div>ℹ️ [SAMPLE] 예시 행 {skippedSampleRows}건은 안전 보호 규칙에 따라 자동 제외되었습니다.</div>
              )}
              {summary.orphanContacts.map((o, idx) => (
                <div key={`oc-${idx}`}>⚠️ {o.message}</div>
              ))}
              {summary.orphanBrands.map((o, idx) => (
                <div key={`ob-${idx}`}>⚠️ {o.message}</div>
              ))}
            </div>
          )}

          {/* Review Controls & Selection Toolbar */}
          <div className="bg-white dark:bg-zinc-900 rounded-lg border border-zinc-200 dark:border-zinc-800 p-4 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2 flex-1 min-w-[260px]">
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => {
                    setSearchQuery(e.target.value);
                    setPage(1);
                  }}
                  placeholder="회사명, 이메일, 참조코드, 브랜드, 중복 사유 검색..."
                  className="flex-1 min-w-[220px] px-3 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                />
                <select
                  value={statusFilter}
                  onChange={(e) => {
                    setStatusFilter(e.target.value as any);
                    setPage(1);
                  }}
                  className="px-2.5 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100"
                >
                  <option value="ALL">전체 상태 ({rows.length})</option>
                  <option value="NEW">신규 등록 ({summary.counts.NEW})</option>
                  <option value="UPDATE">정보 보완 ({summary.counts.UPDATE})</option>
                  <option value="DUPLICATE">중복 데이터 ({summary.counts.DUPLICATE})</option>
                  <option value="REVIEW_REQUIRED">확인 필요 ({summary.counts.REVIEW_REQUIRED})</option>
                  <option value="ERROR">입력 오류 ({summary.counts.ERROR})</option>
                  <option value="EXCLUDED">등록 제외 ({summary.counts.EXCLUDED})</option>
                </select>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={selectedRows.length === 0 || isRevalidating}
                  onClick={openFinalConfirmModal}
                  className="px-4 py-1.5 text-xs font-bold rounded bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40 cursor-pointer"
                >
                  최종 등록 진행 ({selectedRows.length}건 선택됨)
                </button>
              </div>
            </div>

            {/* Distinct Page vs All-Pages Selection Controls */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-100 dark:border-zinc-800 text-xs">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-zinc-600 dark:text-zinc-400">
                  파일: <strong className="text-zinc-900 dark:text-zinc-100">{fileName}</strong> · 선택{" "}
                  <strong className="text-emerald-700 dark:text-emerald-400">{selectedRows.length}</strong> / 적격{" "}
                  <strong>{eligibleRows.length}</strong> / 전체 <strong>{rows.length}</strong>
                </span>
                {isRevalidating && <span className="text-indigo-600 dark:text-indigo-400 font-semibold">재검증 중...</span>}
              </div>

              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={selectCurrentPageEligible}
                  className="px-2.5 py-1 text-[11px] font-medium rounded border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  현재 페이지 적격 선택
                </button>
                <button
                  type="button"
                  onClick={selectAllEligibleAcrossPages}
                  className="px-2.5 py-1 text-[11px] font-semibold rounded border border-emerald-300 dark:border-emerald-700 text-emerald-700 dark:text-emerald-300 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 cursor-pointer"
                >
                  전체 페이지 적격 모두 선택 ({eligibleRows.length})
                </button>
                <button
                  type="button"
                  onClick={clearSelection}
                  className="px-2.5 py-1 text-[11px] font-medium rounded border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  선택 해제
                </button>
                {selectedRows.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowBulkExcludeConfirm(true)}
                    className="px-2.5 py-1 text-[11px] font-medium rounded border border-red-300 dark:border-red-800 text-red-700 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-950/40 cursor-pointer"
                  >
                    선택 행 일괄 제외 ({selectedRows.length})
                  </button>
                )}
                {excludedRows.length > 0 && (
                  <button
                    type="button"
                    onClick={handleRestoreAllExcluded}
                    className="px-2.5 py-1 text-[11px] font-medium rounded border border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40 cursor-pointer"
                  >
                    제외 행 복원 ({excludedRows.length})
                  </button>
                )}
              </div>
            </div>

            {/* Review Data Table */}
            <div className="overflow-x-auto border border-zinc-200 dark:border-zinc-800 rounded-lg">
              <table className="w-full text-xs border-collapse min-w-[1100px]">
                <thead className="bg-zinc-50 dark:bg-zinc-950 text-[11px] text-zinc-600 dark:text-zinc-400 border-b border-zinc-200 dark:border-zinc-800">
                  <tr>
                    <th className="p-2.5 w-10 text-center">선택</th>
                    <th className="p-2.5 w-14 text-left">행#</th>
                    <th className="p-2.5 text-left">회사명 / 브랜드</th>
                    <th className="p-2.5 text-left">담당자 이메일</th>
                    <th className="p-2.5 w-20 text-center">등급</th>
                    <th className="p-2.5 text-left">회사 유형</th>
                    <th className="p-2.5 text-left">주력 상품 분야</th>
                    <th className="p-2.5 w-28 text-center">검증 결과</th>
                    <th className="p-2.5 text-left">중복 / 오류 사유</th>
                    <th className="p-2.5 w-48 text-right">작업</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                  {pageRows.length === 0 ? (
                    <tr>
                      <td colSpan={10} className="p-8 text-center text-zinc-500">
                        조건에 해당하는 행이 없습니다.
                      </td>
                    </tr>
                  ) : (
                    pageRows.map((row) => {
                      const meta = CLASSIFICATION_META[row.classification];
                      const firstError = row.issues.find((i) => i.severity === "ERROR");
                      const existingMatch = row.existingMatches[0];
                      return (
                        <tr
                          key={row.rowId}
                          className={`${
                            row.excluded
                              ? "opacity-60 bg-zinc-50/70 dark:bg-zinc-950/40"
                              : "hover:bg-zinc-50 dark:hover:bg-zinc-800/40"
                          }`}
                        >
                          <td className="p-2.5 text-center">
                            <input
                              type="checkbox"
                              checked={row.selected && row.eligible && !row.excluded}
                              disabled={!row.eligible || row.excluded}
                              onChange={() => toggleRowSelection(row.rowId)}
                              className="cursor-pointer disabled:cursor-not-allowed"
                            />
                          </td>
                          <td className="p-2.5 font-mono text-zinc-500">#{row.excelRowNumber}</td>
                          <td className="p-2.5">
                            <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                              {row.companyName || <span className="text-red-500 italic">(회사명 누락)</span>}
                            </div>
                            <div className="text-[11px] text-zinc-500 flex flex-wrap gap-1.5">
                              {row.companyNameEn && <span>{row.companyNameEn}</span>}
                              {row.brands.length > 0 && <span>· 브랜드 {row.brands.length}개</span>}
                              {row.additionalContacts.length > 0 && (
                                <span>· 추가담당자 +{row.additionalContacts.length}</span>
                              )}
                            </div>
                          </td>
                          <td className="p-2.5">
                            <div className="text-zinc-800 dark:text-zinc-200">
                              {row.contactEmail || <span className="text-red-500 italic">(이메일 누락)</span>}
                            </div>
                            {row.suppressedEmails.length > 0 && (
                              <span className="inline-block mt-0.5 text-[10px] px-1.5 py-0.5 rounded bg-red-100 text-red-700 dark:bg-red-950/60 dark:text-red-300">
                                수신거부 이력 있음 (유지됨)
                              </span>
                            )}
                          </td>
                          <td className="p-2.5 text-center">
                            <span className="px-1.5 py-0.5 rounded text-[11px] font-semibold bg-zinc-100 dark:bg-zinc-800 text-zinc-800 dark:text-zinc-200">
                              {row.grade === "UNRATED" ? "Unrated" : `Grade ${row.grade}`}
                            </span>
                          </td>
                          <td className="p-2.5">
                            <div className="flex flex-wrap gap-1">
                              {row.companyTypes.length === 0 ? (
                                <span className="text-zinc-400">—</span>
                              ) : (
                                row.companyTypes.map((t) => (
                                  <span
                                    key={t}
                                    className="px-1.5 py-0.5 rounded text-[10px] bg-zinc-100 dark:bg-zinc-800 text-zinc-700 dark:text-zinc-300"
                                  >
                                    {COMPANY_TYPE_SHORT_LABELS[t] || t}
                                  </span>
                                ))
                              )}
                            </div>
                          </td>
                          <td className="p-2.5">
                            <div className="flex flex-wrap gap-1">
                              {row.primaryProductCategories.length === 0 ? (
                                <span className="text-zinc-400">—</span>
                              ) : (
                                row.primaryProductCategories.map((c) => {
                                  const opt = PRIMARY_PRODUCT_CATEGORY_OPTIONS.find((o) => o.value === c);
                                  return (
                                    <span
                                      key={c}
                                      className="px-1.5 py-0.5 rounded text-[10px] bg-indigo-50 dark:bg-indigo-950/50 text-indigo-700 dark:text-indigo-300"
                                    >
                                      {opt?.labelKr || c}
                                    </span>
                                  );
                                })
                              )}
                            </div>
                          </td>
                          <td className="p-2.5 text-center">
                            <span className={`inline-block px-2 py-0.5 rounded border text-[10px] font-bold ${meta.badgeClass}`}>
                              {meta.label}
                            </span>
                          </td>
                          <td className="p-2.5 max-w-[260px]">
                            {firstError ? (
                              <div className="text-red-600 dark:text-red-400 text-[11px] leading-snug">
                                {firstError.message}
                                {row.issues.length > 1 && ` (+${row.issues.length - 1}건)`}
                              </div>
                            ) : row.duplicateSummary ? (
                              <div className="text-amber-700 dark:text-amber-300 text-[11px] leading-snug">
                                {row.duplicateSummary}
                              </div>
                            ) : (
                              <span className="text-zinc-400">—</span>
                            )}
                          </td>
                          <td className="p-2.5 text-right whitespace-nowrap space-x-1">
                            <button
                              type="button"
                              onClick={() => setEditingRow(JSON.parse(JSON.stringify(row)))}
                              className="px-2 py-1 text-[11px] font-medium rounded border border-zinc-300 dark:border-zinc-700 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                            >
                              수정
                            </button>
                            {row.existingMatches.length > 0 && !row.excluded && (
                              <button
                                type="button"
                                onClick={() => openCompareModal(row)}
                                className="px-2 py-1 text-[11px] font-semibold rounded border border-amber-400 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 hover:bg-amber-100 cursor-pointer"
                              >
                                비교/해결
                              </button>
                            )}
                            {existingMatch && (
                              <a
                                href={`/admin/brand-marketing?tab=list&companyId=${encodeURIComponent(existingMatch.existingCompanyId)}`}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-block px-2 py-1 text-[11px] font-medium rounded border border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-blue-950/40"
                                title="새 탭에서 기존 회사 상세 보기 (현재 리뷰 상태 유지)"
                              >
                                기존보기
                              </a>
                            )}
                            <button
                              type="button"
                              onClick={() => handleToggleExcludeSingle(row.rowId, !row.excluded)}
                              className="px-2 py-1 text-[11px] font-medium rounded border border-zinc-300 dark:border-zinc-700 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
                            >
                              {row.excluded ? "복원" : "제외"}
                            </button>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {/* Pagination */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between text-xs pt-2">
                <span className="text-zinc-500">
                  페이지 {safePage} / {totalPages} (필터 결과 {filteredRows.length}건)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={safePage <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    className="px-2.5 py-1 rounded border border-zinc-300 dark:border-zinc-700 disabled:opacity-40 cursor-pointer"
                  >
                    이전
                  </button>
                  <button
                    type="button"
                    disabled={safePage >= totalPages}
                    onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                    className="px-2.5 py-1 rounded border border-zinc-300 dark:border-zinc-700 disabled:opacity-40 cursor-pointer"
                  >
                    다음
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* INLINE EDIT CANDIDATE MODAL */}
      {editingRow && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full max-w-3xl max-h-[90vh] flex flex-col shadow-xl">
            <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                  행 #{editingRow.excelRowNumber} 직접 수정 (Staging Only)
                </h4>
                <p className="text-[11px] text-zinc-500">
                  수정 내용은 스테이징 데이터에만 반영되며, 저장 시 서버 재검증이 즉시 실행됩니다.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="text-xs text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 cursor-pointer"
              >
                ✕ 닫기
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">회사명 (필수) *</span>
                  <input
                    type="text"
                    value={editingRow.companyName}
                    onChange={(e) => setEditingRow({ ...editingRow, companyName: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">영문 회사명</span>
                  <input
                    type="text"
                    value={editingRow.companyNameEn}
                    onChange={(e) => setEditingRow({ ...editingRow, companyNameEn: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">담당자 이메일 (필수) *</span>
                  <input
                    type="email"
                    value={editingRow.contactEmail}
                    onChange={(e) => setEditingRow({ ...editingRow, contactEmail: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">담당자 이름</span>
                  <input
                    type="text"
                    value={editingRow.contactName}
                    onChange={(e) => setEditingRow({ ...editingRow, contactName: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">사업자등록번호</span>
                  <input
                    type="text"
                    value={editingRow.businessRegistrationNo}
                    onChange={(e) => setEditingRow({ ...editingRow, businessRegistrationNo: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">공식 웹사이트</span>
                  <input
                    type="text"
                    value={editingRow.officialWebsite}
                    onChange={(e) => setEditingRow({ ...editingRow, officialWebsite: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">대표자명</span>
                  <input
                    type="text"
                    value={editingRow.representative}
                    onChange={(e) => setEditingRow({ ...editingRow, representative: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">대표 전화번호</span>
                  <input
                    type="text"
                    value={editingRow.companyPhone}
                    onChange={(e) => setEditingRow({ ...editingRow, companyPhone: e.target.value })}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  />
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">평가 등급 (Grade)</span>
                  <select
                    value={editingRow.grade}
                    onChange={(e) =>
                      setEditingRow({
                        ...editingRow,
                        grade: e.target.value as any,
                        gradeExplicitlyProvided: true,
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  >
                    {BM_GRADE_OPTIONS.map((g) => (
                      <option key={g.value} value={g.value}>
                        {g.labelEn} ({g.labelKr})
                      </option>
                    ))}
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">검토 상태 (Workflow Status)</span>
                  <select
                    value={editingRow.workflowStatus}
                    onChange={(e) =>
                      setEditingRow({
                        ...editingRow,
                        workflowStatus: e.target.value as any,
                        workflowStatusExplicitlyProvided: true,
                      })
                    }
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  >
                    {BM_WORKFLOW_STATUS_OPTIONS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.value} — {s.labelKr}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              {/* Company Types Checkboxes */}
              <div className="space-y-1.5">
                <div className="font-semibold text-zinc-700 dark:text-zinc-300">회사 유형 (Company Type)</div>
                <div className="flex flex-wrap gap-2">
                  {COMPANY_TYPE_OPTIONS.map((opt) => {
                    const checked = editingRow.companyTypes.includes(opt.value);
                    return (
                      <label
                        key={opt.value}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-zinc-300 dark:border-zinc-700 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const nextTypes: BusinessType[] = checked
                              ? editingRow.companyTypes.filter((t) => t !== opt.value)
                              : [...editingRow.companyTypes, opt.value];
                            setEditingRow({ ...editingRow, companyTypes: nextTypes });
                          }}
                        />
                        <span>{opt.labelKr}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Primary Product Categories Checkboxes */}
              <div className="space-y-1.5">
                <div className="font-semibold text-zinc-700 dark:text-zinc-300">
                  주력 상품 분야 (Primary Product Category)
                </div>
                <div className="flex flex-wrap gap-2">
                  {PRIMARY_PRODUCT_CATEGORY_OPTIONS.map((opt) => {
                    const checked = editingRow.primaryProductCategories.includes(opt.value);
                    return (
                      <label
                        key={opt.value}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded border border-zinc-300 dark:border-zinc-700 cursor-pointer"
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => {
                            const nextCats: PrimaryProductCategory[] = checked
                              ? editingRow.primaryProductCategories.filter((c) => c !== opt.value)
                              : [...editingRow.primaryProductCategories, opt.value];
                            setEditingRow({ ...editingRow, primaryProductCategories: nextCats });
                          }}
                        />
                        <span>{opt.labelKr}</span>
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Company Categories (separate from Primary Product Category) */}
              <label className="block space-y-1">
                <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                  회사 카테고리 (세미콜론 ; 구분 — 주력 상품 분야와 별도)
                </span>
                <input
                  type="text"
                  value={editingRow.companyCategories.join("; ")}
                  onChange={(e) =>
                    setEditingRow({
                      ...editingRow,
                      companyCategories: e.target.value
                        .split(";")
                        .map((s) => s.trim())
                        .filter(Boolean),
                    })
                  }
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </label>

              {/* Represented Brands editor */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                    보유 브랜드 ({editingRow.brands.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingRow({
                        ...editingRow,
                        brands: [
                          ...editingRow.brands,
                          { id: `brand-edit-${Date.now()}`, nameKr: "", nameEn: "" } as BmStagedBrand,
                        ],
                      })
                    }
                    className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 cursor-pointer"
                  >
                    + 브랜드 추가
                  </button>
                </div>
                {editingRow.brands.map((b, idx) => (
                  <div key={b.id} className="flex items-center gap-2">
                    <input
                      type="text"
                      placeholder="한글 브랜드명"
                      value={b.nameKr}
                      onChange={(e) => {
                        const next = [...editingRow.brands];
                        next[idx] = { ...next[idx], nameKr: e.target.value };
                        setEditingRow({
                          ...editingRow,
                          brands: next,
                          brandNameKr: idx === 0 ? e.target.value : editingRow.brandNameKr,
                        });
                      }}
                      className="flex-1 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                    <input
                      type="text"
                      placeholder="영문 브랜드명"
                      value={b.nameEn}
                      onChange={(e) => {
                        const next = [...editingRow.brands];
                        next[idx] = { ...next[idx], nameEn: e.target.value };
                        setEditingRow({
                          ...editingRow,
                          brands: next,
                          brandNameEn: idx === 0 ? e.target.value : editingRow.brandNameEn,
                        });
                      }}
                      className="flex-1 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                    <button
                      type="button"
                      onClick={() => {
                        const next = editingRow.brands.filter((_, i) => i !== idx);
                        setEditingRow({
                          ...editingRow,
                          brands: next,
                          brandNameKr: next[0]?.nameKr || "",
                          brandNameEn: next[0]?.nameEn || "",
                        });
                      }}
                      className="text-red-500 px-1.5 cursor-pointer"
                    >
                      삭제
                    </button>
                  </div>
                ))}
              </div>

              {/* Additional Contacts editor */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-zinc-700 dark:text-zinc-300">
                    추가 담당자 ({editingRow.additionalContacts.length})
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setEditingRow({
                        ...editingRow,
                        additionalContacts: [
                          ...editingRow.additionalContacts,
                          {
                            id: `contact-edit-${Date.now()}`,
                            email: "",
                            name: "",
                            position: "",
                            phone: "",
                            department: "",
                            isPrimary: false,
                            source: "MANUAL",
                          } as BmStagedContact,
                        ],
                      })
                    }
                    className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 cursor-pointer"
                  >
                    + 추가 담당자
                  </button>
                </div>
                {editingRow.additionalContacts.map((c, idx) => (
                  <div key={c.id} className="grid grid-cols-12 gap-1.5 items-center">
                    <input
                      type="email"
                      placeholder="이메일"
                      value={c.email}
                      onChange={(e) => {
                        const next = [...editingRow.additionalContacts];
                        next[idx] = { ...next[idx], email: e.target.value };
                        setEditingRow({ ...editingRow, additionalContacts: next });
                      }}
                      className="col-span-5 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                    <input
                      type="text"
                      placeholder="이름"
                      value={c.name}
                      onChange={(e) => {
                        const next = [...editingRow.additionalContacts];
                        next[idx] = { ...next[idx], name: e.target.value };
                        setEditingRow({ ...editingRow, additionalContacts: next });
                      }}
                      className="col-span-3 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                    <input
                      type="text"
                      placeholder="직책"
                      value={c.position}
                      onChange={(e) => {
                        const next = [...editingRow.additionalContacts];
                        next[idx] = { ...next[idx], position: e.target.value };
                        setEditingRow({ ...editingRow, additionalContacts: next });
                      }}
                      className="col-span-3 px-2 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                    />
                    <button
                      type="button"
                      onClick={() =>
                        setEditingRow({
                          ...editingRow,
                          additionalContacts: editingRow.additionalContacts.filter((_, i) => i !== idx),
                        })
                      }
                      className="col-span-1 text-red-500 cursor-pointer"
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </div>

              <label className="block space-y-1">
                <span className="font-semibold text-zinc-700 dark:text-zinc-300">내부 메모 (Internal Notes)</span>
                <textarea
                  rows={2}
                  value={editingRow.internalNotes}
                  onChange={(e) => setEditingRow({ ...editingRow, internalNotes: e.target.value })}
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                />
              </label>
            </div>

            <div className="p-4 border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingRow(null)}
                className="px-3 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleSaveEditModal}
                className="px-4 py-1.5 text-xs font-semibold rounded bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 cursor-pointer"
              >
                저장 및 서버 재검증
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SIDE-BY-SIDE DUPLICATE COMPARISON & RESOLUTION MODAL */}
      {comparingRow && activeCompareMatch && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full max-w-4xl max-h-[90vh] flex flex-col shadow-xl">
            <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
              <div>
                <h4 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
                  중복 회사 비교 및 해결 — 엑셀 #{comparingRow.excelRowNumber}행
                </h4>
                <p className="text-[11px] text-amber-700 dark:text-amber-300">
                  감지 사유: {activeCompareMatch.reason}
                </p>
              </div>
              <div className="flex items-center gap-2">
                <a
                  href={`/admin/brand-marketing?tab=list&companyId=${encodeURIComponent(activeCompareMatch.existingCompanyId)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1 text-[11px] font-semibold rounded border border-blue-300 dark:border-blue-800 text-blue-700 dark:text-blue-300"
                >
                  기존 회사 상세 보기 ↗
                </a>
                <button
                  type="button"
                  onClick={() => setComparingRow(null)}
                  className="text-xs text-zinc-500 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            </div>

            <div className="p-4 overflow-y-auto space-y-4 text-xs">
              {comparingRow.existingMatches.length > 1 && (
                <div className="flex items-center gap-2">
                  <span className="font-semibold">비교 대상 기존 회사 선택:</span>
                  <select
                    value={compareTargetId}
                    onChange={(e) => setCompareTargetId(e.target.value)}
                    className="px-2.5 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                  >
                    {comparingRow.existingMatches.map((m) => (
                      <option key={m.existingCompanyId} value={m.existingCompanyId}>
                        {m.reason}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Side-by-side comparison table */}
              <div className="border border-zinc-200 dark:border-zinc-800 rounded-lg overflow-hidden">
                <table className="w-full text-xs border-collapse">
                  <thead className="bg-zinc-50 dark:bg-zinc-950 text-[11px] text-zinc-500 border-b border-zinc-200 dark:border-zinc-800">
                    <tr>
                      <th className="p-2 text-left w-36">항목</th>
                      <th className="p-2 text-left">기존 DB 값 (Existing)</th>
                      <th className="p-2 text-left">업로드 엑셀 값 (Incoming)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
                    {[
                      ["회사명", activeCompareMatch.snapshot.companyNameKr, comparingRow.companyName],
                      ["영문 회사명", activeCompareMatch.snapshot.companyNameEn || "—", comparingRow.companyNameEn || "—"],
                      ["사업자등록번호", activeCompareMatch.snapshot.businessRegistrationNumber || "—", comparingRow.businessRegistrationNo || "—"],
                      ["웹사이트", activeCompareMatch.snapshot.officialWebsite || "—", comparingRow.officialWebsite || "—"],
                      ["주소", activeCompareMatch.snapshot.legalAddress || "—", comparingRow.legalAddress || "—"],
                      ["대표 전화번호", activeCompareMatch.snapshot.companyPhone || "—", comparingRow.companyPhone || "—"],
                      [
                        "담당자 목록",
                        activeCompareMatch.snapshot.contacts.map((c) => `${c.email}${c.isPrimary ? " (주)" : ""}`).join(", ") || "—",
                        [comparingRow.contactEmail, ...comparingRow.additionalContacts.map((c) => c.email)].filter(Boolean).join(", "),
                      ],
                      [
                        "브랜드 목록",
                        activeCompareMatch.snapshot.brands.map((b) => b.nameKr).join(", ") || "—",
                        comparingRow.brands.map((b) => b.nameKr).join(", ") || "—",
                      ],
                      ["평가 등급", activeCompareMatch.snapshot.grade, comparingRow.gradeExplicitlyProvided ? comparingRow.grade : "(미입력 — 기존 유지)"],
                      ["검토 상태", activeCompareMatch.snapshot.status, comparingRow.workflowStatusExplicitlyProvided ? comparingRow.workflowStatus : "(미입력 — 기존 유지)"],
                      ["회사 유형", activeCompareMatch.snapshot.businessTypes.join(", ") || "—", comparingRow.companyTypes.join(", ") || "—"],
                      ["주력 상품 분야", activeCompareMatch.snapshot.primaryProductCategories.join(", ") || "—", comparingRow.primaryProductCategories.join(", ") || "—"],
                      ["내부 메모", activeCompareMatch.snapshot.internalNotes || "—", comparingRow.internalNotes || "—"],
                    ].map(([label, exVal, inVal]) => (
                      <tr key={label}>
                        <td className="p-2 font-semibold bg-zinc-50/50 dark:bg-zinc-950/30">{label}</td>
                        <td className="p-2 text-zinc-700 dark:text-zinc-300 break-all">{exVal}</td>
                        <td className="p-2 text-zinc-900 dark:text-zinc-100 break-all">{inVal}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {/* Resolution choices */}
              <div className="space-y-2 pt-2">
                <div className="font-bold text-zinc-900 dark:text-zinc-100">해결 방식 선택:</div>

                <label className="flex items-start gap-2 p-2.5 rounded border border-zinc-200 dark:border-zinc-800 cursor-pointer">
                  <input
                    type="radio"
                    name="bm-resolve"
                    checked={compareResolution === "ENRICH_EXISTING"}
                    onChange={() => setCompareResolution("ENRICH_EXISTING")}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-semibold">A. 기존 회사 정보 보완 (Enrich Existing Company)</div>
                    <div className="text-[11px] text-zinc-500">
                      비어 있는 필드만 채우고 신규 담당자·브랜드만 추가합니다. 기존 입력값·평가 등급·검토 상태·주 담당자·이메일 이력·수신거부는 100% 보존됩니다.
                    </div>
                  </div>
                </label>

                <label className="flex items-start gap-2 p-2.5 rounded border border-zinc-200 dark:border-zinc-800 cursor-pointer">
                  <input
                    type="radio"
                    name="bm-resolve"
                    checked={compareResolution === "EXPLICIT_FIELD_UPDATE"}
                    onChange={() => setCompareResolution("EXPLICIT_FIELD_UPDATE")}
                    className="mt-0.5"
                  />
                  <div className="flex-1 space-y-2">
                    <div className="font-semibold">B. 선택 필드 명시적 업데이트 (Explicit Field Update)</div>
                    <div className="text-[11px] text-zinc-500">
                      아래에서 덮어쓰기를 승인할 충돌 필드만 선택하세요. 선택하지 않은 필드는 기존 DB 값이 유지됩니다.
                    </div>
                    {compareResolution === "EXPLICIT_FIELD_UPDATE" && (
                      <div className="flex flex-wrap gap-2 pt-1">
                        {comparingRow.conflictingFields.length === 0 ? (
                          <span className="text-[11px] text-zinc-500">충돌 필드가 없습니다 (빈 필드 보완과 동일).</span>
                        ) : (
                          comparingRow.conflictingFields.map((fKey) => {
                            const checked = compareApprovedFields.includes(fKey);
                            return (
                              <label
                                key={fKey}
                                className="inline-flex items-center gap-1.5 px-2 py-1 rounded border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40"
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() =>
                                    setCompareApprovedFields(
                                      checked
                                        ? compareApprovedFields.filter((x) => x !== fKey)
                                        : [...compareApprovedFields, fKey]
                                    )
                                  }
                                />
                                <span>{COMPARE_FIELD_LABELS[fKey] || fKey}</span>
                              </label>
                            );
                          })
                        )}
                      </div>
                    )}
                  </div>
                </label>

                <label className="flex items-start gap-2 p-2.5 rounded border border-zinc-200 dark:border-zinc-800 cursor-pointer">
                  <input
                    type="radio"
                    name="bm-resolve"
                    checked={compareResolution === "CREATE_SEPARATE"}
                    onChange={() => setCompareResolution("CREATE_SEPARATE")}
                    className="mt-0.5"
                  />
                  <div className="flex-1 space-y-2">
                    <div className="font-semibold">C. 별도 법인/회사로 신규 등록 (Create Separate Company)</div>
                    <div className="text-[11px] text-zinc-500">
                      유사명·공유 도메인/이메일일 뿐 실제 다른 법인임이 확인된 경우에만 선택하세요.
                    </div>
                    {compareResolution === "CREATE_SEPARATE" && (
                      <div className="space-y-1.5 pt-1">
                        <label className="flex items-center gap-1.5 font-semibold text-amber-800 dark:text-amber-300">
                          <input
                            type="checkbox"
                            checked={compareSeparateConfirm}
                            onChange={(e) => setCompareSeparateConfirm(e.target.checked)}
                          />
                          <span>기존 회사와 다른 별도 법인임을 확인했습니다 (필수).</span>
                        </label>
                        <input
                          type="text"
                          value={compareSeparateReason}
                          onChange={(e) => setCompareSeparateReason(e.target.value)}
                          placeholder="별도 등록 사유 (예: 사업자번호 상이 / 별도 법인)"
                          className="w-full px-2.5 py-1 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950"
                        />
                      </div>
                    )}
                  </div>
                </label>

                <label className="flex items-start gap-2 p-2.5 rounded border border-zinc-200 dark:border-zinc-800 cursor-pointer">
                  <input
                    type="radio"
                    name="bm-resolve"
                    checked={compareResolution === "EXCLUDE"}
                    onChange={() => setCompareResolution("EXCLUDE")}
                    className="mt-0.5"
                  />
                  <div>
                    <div className="font-semibold">D. 등록 대상에서 제외 (Exclude From Import)</div>
                    <div className="text-[11px] text-zinc-500">
                      현재 업로드 대상에서만 제외합니다. 기존 DB 데이터는 변경되거나 삭제되지 않습니다.
                    </div>
                  </div>
                </label>
              </div>
            </div>

            <div className="p-4 border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setComparingRow(null)}
                className="px-3 py-1.5 text-xs rounded border border-zinc-300 dark:border-zinc-700 cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                disabled={compareResolution === "CREATE_SEPARATE" && !compareSeparateConfirm}
                onClick={handleApplyCompareResolution}
                className="px-4 py-1.5 text-xs font-semibold rounded bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900 disabled:opacity-40 cursor-pointer"
              >
                해결 적용 및 재검증
              </button>
            </div>
          </div>
        </div>
      )}

      {/* BULK EXCLUDE CONFIRMATION MODAL */}
      {showBulkExcludeConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full max-w-md p-5 space-y-4 shadow-xl text-xs">
            <h4 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
              선택한 {selectedRows.length}개 회사를 등록 대상에서 제외할까요?
            </h4>
            <p className="text-zinc-600 dark:text-zinc-400 leading-relaxed">
              제외 시 해당 회사에 연결된 추가 담당자{" "}
              <strong>{selectedRows.reduce((acc, r) => acc + r.additionalContacts.length, 0)}명</strong>과 브랜드{" "}
              <strong>{selectedRows.reduce((acc, r) => acc + r.brands.length, 0)}개</strong>도 함께 등록 대상에서 제외됩니다.
              기존 DB 데이터·이메일 이력·수신거부 기록은 절대 삭제되지 않으며, 최종 등록 전 언제든 복원할 수 있습니다.
            </p>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowBulkExcludeConfirm(false)}
                className="px-3 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                onClick={handleConfirmBulkExclude}
                className="px-4 py-1.5 font-semibold rounded bg-red-600 text-white hover:bg-red-700 cursor-pointer"
              >
                일괄 제외 확인
              </button>
            </div>
          </div>
        </div>
      )}

      {/* FINAL REGISTRATION CONFIRMATION MODAL */}
      {showFinalConfirm && (
        <div className="fixed inset-0 z-50 bg-black/60 flex items-center justify-center p-4">
          <div className="bg-white dark:bg-zinc-900 rounded-xl border border-zinc-200 dark:border-zinc-800 w-full max-w-md p-5 space-y-4 shadow-xl text-xs">
            <h4 className="text-sm font-bold text-zinc-900 dark:text-zinc-100">
              최종 브랜드 목록 등록 확정
            </h4>
            <p className="text-zinc-500">
              아래 선택된 적격 항목만 실제 Brand List에 등록됩니다. 미해결 중복·오류·제외 행은 등록되지 않으며 이메일은 발송되지 않습니다.
            </p>
            <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800">
              <div className="p-2.5 flex justify-between">
                <span>신규 등록 회사 (Selected New)</span>
                <strong className="text-emerald-700 dark:text-emerald-400">{confirmStats.selectedNew}</strong>
              </div>
              <div className="p-2.5 flex justify-between">
                <span>기존 회사 보완/업데이트 (Selected Updates)</span>
                <strong className="text-blue-700 dark:text-blue-400">{confirmStats.selectedUpdates}</strong>
              </div>
              <div className="p-2.5 flex justify-between">
                <span>등록 예정 담당자 (Contacts to Add)</span>
                <strong>{confirmStats.contactsToAdd}</strong>
              </div>
              <div className="p-2.5 flex justify-between">
                <span>등록 예정 브랜드 (Brands to Add)</span>
                <strong>{confirmStats.brandsToAdd}</strong>
              </div>
              <div className="p-2.5 flex justify-between text-zinc-500">
                <span>제외된 행 (Excluded Rows)</span>
                <strong>{confirmStats.excluded}</strong>
              </div>
              <div className="p-2.5 flex justify-between text-zinc-500">
                <span>미해결/미선택 행 (Unresolved / Skipped)</span>
                <strong>{confirmStats.unresolved}</strong>
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                disabled={isExecuting}
                onClick={() => setShowFinalConfirm(false)}
                className="px-3 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                disabled={isExecuting || confirmStats.selectedNew + confirmStats.selectedUpdates === 0}
                onClick={handleExecuteFinalRegistration}
                className="px-4 py-1.5 font-bold rounded bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-40 cursor-pointer"
              >
                {isExecuting ? "등록 처리 중..." : "최종 등록 실행"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
