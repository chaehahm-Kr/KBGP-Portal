"use client";

import React, { useRef, useState } from "react";
import { useRouter } from "next/navigation";
import {
  adminDownloadAnnotatedErrorWorkbookAction,
  adminDownloadBulkProductTemplateAction,
  adminExecuteBulkProductImportAction,
  adminGenerateCombinedBulkErrorReportAction,
  adminIngestBulkProductMediaBatchAction,
  adminValidateBulkProductExcelAction,
} from "@/lib/product/admin-bulk-import-actions";
import {
  BULK_IMPORT_MAX_ROWS,
  BULK_PRODUCT_COLUMNS,
  BULK_PRODUCT_COLUMNS_V1,
  COMMON_BULK_ATTRIBUTES,
  type BulkImportExecutionResult,
  type BulkMediaFailureItem,
  type BulkPendingMediaTask,
  type BulkPreviewResult,
  type BulkValidatedRow,
} from "@/lib/product/bulk-import-types";
import { isComplianceV1Enabled } from "@/lib/compliance/v1-feature-gate";

interface AdminBulkProductUploadModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportSuccess?: (createdCount: number) => void;
}

type WizardStep = 1 | 2 | 3 | 4 | 5;
type PreviewFilter = "ALL" | "VALID" | "WARNING" | "DUPLICATE" | "INVALID";
type ResultDetailTab = "SKIPPED_ERRORS" | "MEDIA_FAILURES";

const PREVIEW_PAGE_SIZE = 6;
const CONFIRM_PAGE_SIZE = 6;
const RESULT_PAGE_SIZE = 5;
const MEDIA_BATCH_PRODUCT_CHUNK = 5;

const STEP_DEFINITIONS: { step: WizardStep; label: string }[] = [
  { step: 1, label: "1. 양식 받기" },
  { step: 2, label: "2. 파일 업로드" },
  { step: 3, label: "3. 데이터 검증" },
  { step: 4, label: "4. 등록 확인" },
  { step: 5, label: "5. 등록 결과" },
];

function triggerBase64XlsxDownload(base64: string, fileName: string) {
  const binaryString = window.atob(base64);
  const len = binaryString.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binaryString.charCodeAt(i);
  }
  const blob = new Blob([bytes], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function AdminBulkProductUploadModal({
  isOpen,
  onClose,
  onImportSuccess,
}: AdminBulkProductUploadModalProps) {
  const router = useRouter();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const isV1 = isComplianceV1Enabled();
  const totalCols = isV1 ? BULK_PRODUCT_COLUMNS_V1.length : BULK_PRODUCT_COLUMNS.length;
  const optionalCols = totalCols - 4;

  const [step, setStep] = useState<WizardStep>(1);
  const [isDownloadingTemplate, setIsDownloadingTemplate] = useState(false);
  const [templateMeta, setTemplateMeta] = useState<{ downloaded: boolean; activeBrandCount?: number }>({
    downloaded: false,
  });

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isValidating, setIsValidating] = useState(false);
  const [previewResult, setPreviewResult] = useState<BulkPreviewResult | null>(null);
  const [previewFilter, setPreviewFilter] = useState<PreviewFilter>("ALL");
  const [previewPage, setPreviewPage] = useState<number>(1);
  const [confirmPage, setConfirmPage] = useState<number>(1);
  const [isDownloadingAnnotatedWorkbook, setIsDownloadingAnnotatedWorkbook] = useState(false);

  const [submissionKey, setSubmissionKey] = useState<string>("");
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [importResult, setImportResult] = useState<BulkImportExecutionResult | null>(null);

  // Phase 2 chunked media ingestion state
  const [isIngestingMedia, setIsIngestingMedia] = useState(false);
  const [mediaProgress, setMediaProgress] = useState<{ done: number; total: number }>({
    done: 0,
    total: 0,
  });
  const [imagesImportedCount, setImagesImportedCount] = useState(0);
  const [duplicateImagesSkippedCount, setDuplicateImagesSkippedCount] = useState(0);
  const [mediaFailures, setMediaFailures] = useState<BulkMediaFailureItem[]>([]);
  const [retryMediaTasks, setRetryMediaTasks] = useState<BulkPendingMediaTask[]>([]);
  const [isDownloadingReport, setIsDownloadingReport] = useState(false);

  const [resultTab, setResultTab] = useState<ResultDetailTab>("SKIPPED_ERRORS");
  const [errorPage, setErrorPage] = useState<number>(1);
  const [mediaFailurePage, setMediaFailurePage] = useState<number>(1);

  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  if (!isOpen) return null;

  const isBusy = isValidating || isSubmitting || isIngestingMedia;

  const resetModalState = () => {
    setStep(1);
    setIsDownloadingTemplate(false);
    setTemplateMeta({ downloaded: false });
    setSelectedFile(null);
    setIsDragging(false);
    setIsValidating(false);
    setPreviewResult(null);
    setPreviewFilter("ALL");
    setPreviewPage(1);
    setConfirmPage(1);
    setIsDownloadingAnnotatedWorkbook(false);
    setSubmissionKey("");
    setIsSubmitting(false);
    setImportResult(null);
    setIsIngestingMedia(false);
    setMediaProgress({ done: 0, total: 0 });
    setImagesImportedCount(0);
    setDuplicateImagesSkippedCount(0);
    setMediaFailures([]);
    setRetryMediaTasks([]);
    setIsDownloadingReport(false);
    setResultTab("SKIPPED_ERRORS");
    setErrorPage(1);
    setMediaFailurePage(1);
    setErrorBanner(null);
  };

  const handleClose = () => {
    if (isBusy) return;
    if (importResult && importResult.createdCount > 0) {
      router.refresh();
    }
    resetModalState();
    onClose();
  };

  const handleDownloadTemplate = async () => {
    setErrorBanner(null);
    setIsDownloadingTemplate(true);
    try {
      const res = await adminDownloadBulkProductTemplateAction();
      if (!res.success || !res.base64 || !res.fileName) {
        setErrorBanner(res.error || "Excel 양식을 다운로드하지 못했습니다.");
        return;
      }
      triggerBase64XlsxDownload(res.base64, res.fileName);
      setTemplateMeta({ downloaded: true, activeBrandCount: res.activeBrandCount });
    } catch (err: any) {
      setErrorBanner(err?.message || "Excel 양식 생성 중 오류가 발생했습니다.");
    } finally {
      setIsDownloadingTemplate(false);
    }
  };

  const acceptFileSelection = (file: File | null | undefined) => {
    setErrorBanner(null);
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".xlsx")) {
      setSelectedFile(null);
      setErrorBanner(
        "지원하지 않는 파일 형식입니다. .xlsx 형식의 Excel 파일만 업로드할 수 있습니다."
      );
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setSelectedFile(null);
      setErrorBanner("파일 크기가 허용 한도(10 MB)를 초과했습니다.");
      return;
    }
    setSelectedFile(file);
  };

  const handleValidateFile = async () => {
    if (!selectedFile) {
      setErrorBanner("먼저 업로드할 .xlsx 파일을 선택해 주세요.");
      return;
    }
    setErrorBanner(null);
    setIsValidating(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      const res = await adminValidateBulkProductExcelAction(formData);
      if (!res.success || !res.summary || !res.rows) {
        setErrorBanner(res.error || "업로드된 Excel 파일을 검증하지 못했습니다.");
        return;
      }
      setPreviewResult(res);
      setPreviewFilter("ALL");
      setPreviewPage(1);
      setConfirmPage(1);
      setSubmissionKey(
        typeof crypto !== "undefined" && crypto.randomUUID
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`
      );
      setStep(3);
    } catch (err: any) {
      setErrorBanner(err?.message || "Excel 데이터 검증 중 예기치 않은 오류가 발생했습니다.");
    } finally {
      setIsValidating(false);
    }
  };

  const runChunkedMediaIngestion = async (
    tasksToRun: BulkPendingMediaTask[],
    initialVideoFailures: BulkMediaFailureItem[],
    isRetryRun: boolean
  ) => {
    if (tasksToRun.length === 0) {
      if (!isRetryRun && initialVideoFailures.length > 0) {
        setResultTab("MEDIA_FAILURES");
      }
      return;
    }

    setIsIngestingMedia(true);
    setMediaProgress({ done: 0, total: tasksToRun.length });

    let newlyImportedImages = 0;
    let newlySkippedDuplicates = 0;
    const collectedImageFailures: BulkMediaFailureItem[] = [];
    const collectedRetryTasks: BulkPendingMediaTask[] = [];

    try {
      for (let i = 0; i < tasksToRun.length; i += MEDIA_BATCH_PRODUCT_CHUNK) {
        const chunk = tasksToRun.slice(i, i + MEDIA_BATCH_PRODUCT_CHUNK);
        const batchRes = await adminIngestBulkProductMediaBatchAction(chunk);
        if (batchRes.success) {
          newlyImportedImages += batchRes.imagesImportedCount;
          newlySkippedDuplicates += batchRes.duplicatesSkippedCount;
          collectedImageFailures.push(...batchRes.failures);
          collectedRetryTasks.push(...batchRes.retryTasks);
        } else {
          for (const task of chunk) {
            for (const u of task.imageUrls) {
              collectedImageFailures.push({
                excelRowNumber: task.excelRowNumber,
                productId: task.productId,
                manufactureSku: task.manufactureSku,
                productNameEn: task.productNameEn,
                columnHeader: u.columnHeader,
                slotNumber: u.slotNumber,
                url: u.url,
                errorReason: batchRes.error || "배치 미디어 수집 요청이 실패했습니다.",
                correctiveGuidance: "'실패 이미지 재시도' 버튼을 눌러 다시 시도해 주세요.",
              });
            }
            collectedRetryTasks.push(task);
          }
        }
        setMediaProgress({
          done: Math.min(i + chunk.length, tasksToRun.length),
          total: tasksToRun.length,
        });
        setImagesImportedCount((prev) =>
          isRetryRun ? prev + batchRes.imagesImportedCount : newlyImportedImages
        );
        setDuplicateImagesSkippedCount((prev) =>
          isRetryRun ? prev + batchRes.duplicatesSkippedCount : newlySkippedDuplicates
        );
      }

      const combinedFailures = [...initialVideoFailures, ...collectedImageFailures].sort(
        (a, b) => a.excelRowNumber - b.excelRowNumber || a.slotNumber - b.slotNumber
      );
      setMediaFailures(combinedFailures);
      setRetryMediaTasks(collectedRetryTasks);
      setMediaFailurePage(1);

      if (
        combinedFailures.length > 0 &&
        (isRetryRun || (importResult?.rejectedRows.length ?? 0) === 0)
      ) {
        setResultTab("MEDIA_FAILURES");
      }

      if (newlyImportedImages > 0) {
        router.refresh();
      }
    } finally {
      setIsIngestingMedia(false);
    }
  };

  const handleConfirmImport = async () => {
    if (!selectedFile || !previewResult?.summary || isBusy) return;
    if (previewResult.summary.importableRows === 0) return;

    setErrorBanner(null);
    setIsSubmitting(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("submissionKey", submissionKey);

      const res = await adminExecuteBulkProductImportAction(formData);
      if (!res.success) {
        setErrorBanner(res.error || "어드민 상품 대량 등록 처리에 실패했습니다.");
        setIsSubmitting(false);
        return;
      }

      const initialVideoFailures = res.mediaFailures ?? [];
      setImportResult(res);
      setImagesImportedCount(0);
      setDuplicateImagesSkippedCount(0);
      setMediaFailures(initialVideoFailures);
      setRetryMediaTasks(res.pendingMediaTasks ?? []);
      setErrorPage(1);
      setMediaFailurePage(1);
      setResultTab(
        res.rejectedRows.length > 0
          ? "SKIPPED_ERRORS"
          : initialVideoFailures.length > 0
          ? "MEDIA_FAILURES"
          : "SKIPPED_ERRORS"
      );
      setStep(5);
      setIsSubmitting(false);

      if (res.createdCount > 0) {
        router.refresh();
        onImportSuccess?.(res.createdCount);
      }

      if ((res.pendingMediaTasks?.length ?? 0) > 0) {
        await runChunkedMediaIngestion(res.pendingMediaTasks, initialVideoFailures, false);
      }
    } catch (err: any) {
      setErrorBanner(err?.message || "상품 등록 중 예기치 않은 오류가 발생했습니다.");
      setIsSubmitting(false);
    }
  };

  const handleRetryFailedMedia = async () => {
    if (isBusy || retryMediaTasks.length === 0) return;
    setErrorBanner(null);
    const preservedVideoFailures = mediaFailures.filter((f) => f.slotNumber === 11);
    await runChunkedMediaIngestion(retryMediaTasks, preservedVideoFailures, true);
  };

  const handleDownloadCombinedReport = async () => {
    if (!importResult || isDownloadingReport) return;
    setIsDownloadingReport(true);
    try {
      if (mediaFailures.length === 0 && importResult.errorReportBase64) {
        triggerBase64XlsxDownload(
          importResult.errorReportBase64,
          importResult.errorReportFilename || "KSN_Admin_Bulk_Import_Report.xlsx"
        );
        return;
      }
      const reportRes = await adminGenerateCombinedBulkErrorReportAction({
        rejectedRows: importResult.rejectedRows,
        mediaFailures,
      });
      if (!reportRes.success || !reportRes.base64) {
        setErrorBanner(reportRes.error || "결과·오류 리포트를 생성하지 못했습니다.");
        return;
      }
      triggerBase64XlsxDownload(
        reportRes.base64,
        reportRes.fileName || "KSN_Admin_Bulk_Import_Report.xlsx"
      );
    } catch (err: any) {
      setErrorBanner(err?.message || "리포트 다운로드 중 오류가 발생했습니다.");
    } finally {
      setIsDownloadingReport(false);
    }
  };

  const handleDownloadAnnotatedWorkbook = async () => {
    if (!selectedFile || isDownloadingAnnotatedWorkbook) return;
    setErrorBanner(null);
    setIsDownloadingAnnotatedWorkbook(true);
    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      const res = await adminDownloadAnnotatedErrorWorkbookAction(formData);
      if (!res.success || !res.base64 || !res.fileName) {
        setErrorBanner(res.error || "오류 표시 Excel을 생성하지 못했습니다.");
        return;
      }
      triggerBase64XlsxDownload(res.base64, res.fileName);
    } catch (err: any) {
      setErrorBanner(err?.message || "오류 표시 Excel 다운로드 중 오류가 발생했습니다.");
    } finally {
      setIsDownloadingAnnotatedWorkbook(false);
    }
  };

  const allPreviewRows: BulkValidatedRow[] = previewResult?.rows ?? [];
  const filteredPreviewRows = allPreviewRows.filter((r) => {
    if (previewFilter === "ALL") return true;
    if (previewFilter === "DUPLICATE") return r.isDuplicateError;
    return r.status === previewFilter;
  });

  const totalPreviewPages = Math.max(1, Math.ceil(filteredPreviewRows.length / PREVIEW_PAGE_SIZE));
  const safePreviewPage = Math.min(previewPage, totalPreviewPages);
  const pagedPreviewRows = filteredPreviewRows.slice(
    (safePreviewPage - 1) * PREVIEW_PAGE_SIZE,
    safePreviewPage * PREVIEW_PAGE_SIZE
  );

  const importableRows = allPreviewRows.filter((r) => r.status !== "INVALID" && r.payload);
  const skippedRowsPreview = allPreviewRows.filter((r) => r.status === "INVALID");
  const uniqueResolvedBrands = new Set(
    importableRows.map((r) => r.payload?.brand_name).filter(Boolean)
  );
  const uniqueResolvedCompanies = new Set(
    importableRows.map((r) => r.payload?.company_name).filter(Boolean)
  );

  const totalConfirmPages = Math.max(1, Math.ceil(importableRows.length / CONFIRM_PAGE_SIZE));
  const safeConfirmPage = Math.min(confirmPage, totalConfirmPages);
  const pagedConfirmRows = importableRows.slice(
    (safeConfirmPage - 1) * CONFIRM_PAGE_SIZE,
    safeConfirmPage * CONFIRM_PAGE_SIZE
  );

  const rejectedList = importResult?.rejectedRows ?? [];
  const totalErrorPages = Math.max(1, Math.ceil(rejectedList.length / RESULT_PAGE_SIZE));
  const safeErrorPage = Math.min(errorPage, totalErrorPages);
  const pagedErrorRows = rejectedList.slice(
    (safeErrorPage - 1) * RESULT_PAGE_SIZE,
    safeErrorPage * RESULT_PAGE_SIZE
  );

  const totalMediaFailPages = Math.max(1, Math.ceil(mediaFailures.length / RESULT_PAGE_SIZE));
  const safeMediaFailPage = Math.min(mediaFailurePage, totalMediaFailPages);
  const pagedMediaFailures = mediaFailures.slice(
    (safeMediaFailPage - 1) * RESULT_PAGE_SIZE,
    safeMediaFailPage * RESULT_PAGE_SIZE
  );

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-4"
      onClick={handleClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="admin-bulk-upload-modal-title"
        className="relative w-full max-w-4xl max-h-[calc(100vh-1.5rem)] sm:max-h-[calc(100vh-2.5rem)] flex flex-col rounded-xl border border-zinc-200 bg-white shadow-2xl dark:border-zinc-800 dark:bg-zinc-900 overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-3 border-b border-zinc-200 px-5 py-3 dark:border-zinc-800 shrink-0">
          <div className="flex flex-wrap items-center gap-2 min-w-0">
            <h2
              id="admin-bulk-upload-modal-title"
              className="text-sm sm:text-base font-bold text-zinc-900 dark:text-white truncate"
            >
              Excel 대량 등록 (Admin Multi-Brand)
            </h2>
            <span className="rounded bg-zinc-100 px-2 py-0.5 text-[11px] font-semibold text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300 shrink-0">
              Draft · Hidden · 총 {totalCols}열 · 최대 {BULK_IMPORT_MAX_ROWS}건
            </span>
          </div>
          <button
            type="button"
            onClick={handleClose}
            disabled={isBusy}
            aria-label="Excel 대량 등록 창 닫기"
            className="rounded-md p-1 text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200 disabled:opacity-40 cursor-pointer shrink-0"
          >
            ✕
          </button>
        </div>

        {/* 5-Step Stepper */}
        <div className="border-b border-zinc-200 bg-zinc-50/70 px-4 sm:px-5 py-2 dark:border-zinc-800 dark:bg-zinc-950/50 shrink-0">
          <div className="grid grid-cols-5 gap-1 sm:gap-1.5">
            {STEP_DEFINITIONS.map((item) => {
              const isCurrent = step === item.step;
              const isCompleted = step > item.step;
              return (
                <div
                  key={item.step}
                  className={`flex items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-[11px] sm:text-xs font-bold text-center truncate transition-colors ${
                    isCurrent
                      ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-950 shadow-2xs"
                      : isCompleted
                      ? "bg-emerald-50 text-emerald-700 border border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-400 dark:border-emerald-900"
                      : "text-zinc-400 dark:text-zinc-500 bg-transparent"
                  }`}
                >
                  {isCompleted && <span className="shrink-0">✓</span>}
                  <span className="truncate">{item.label}</span>
                </div>
              );
            })}
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4 min-h-[340px] flex flex-col justify-between gap-3">
          <div className="space-y-3">
            {errorBanner && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2 text-xs font-medium text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-300 flex items-start justify-between gap-3">
                <span className="break-words">{errorBanner}</span>
                <button
                  type="button"
                  onClick={() => setErrorBanner(null)}
                  className="text-rose-500 hover:text-rose-700 font-bold shrink-0 cursor-pointer"
                >
                  ✕
                </button>
              </div>
            )}

            {/* STEP 1: 양식 받기 */}
            {step === 1 && (
              <div className="space-y-3">
                <div className="rounded-xl border border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-950/40 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="space-y-1 min-w-0">
                    <h3 className="text-sm font-bold text-zinc-900 dark:text-white">
                      공식 어드민 다중 브랜드 Excel 양식 다운로드 (.xlsx)
                    </h3>
                    <p className="text-xs text-zinc-600 dark:text-zinc-400">
                      등록된 전체 활성 브랜드(소속 회사 포함), 1~3Depth 연동 카테고리, 미디어 URL, 공통 속성({COMMON_BULK_ATTRIBUTES.length}종) 및 최신 기준 시트가 포함됩니다.
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleDownloadTemplate}
                    disabled={isDownloadingTemplate}
                    className="shrink-0 rounded-lg bg-zinc-900 px-4 py-2 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-50 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-100 cursor-pointer shadow-2xs"
                  >
                    {isDownloadingTemplate ? "양식 생성 중..." : "⬇ 공식 Excel 양식 받기"}
                  </button>
                </div>

                {templateMeta.downloaded && (
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 px-3.5 py-2 text-xs font-medium text-emerald-800 dark:border-emerald-900/60 dark:bg-emerald-950/30 dark:text-emerald-300">
                    ✓ 공식 양식이 다운로드되었습니다
                    {typeof templateMeta.activeBrandCount === "number"
                      ? ` (활성 브랜드 ${templateMeta.activeBrandCount}개 포함)`
                      : ""}
                    . <strong>&quot;Products&quot;</strong> 시트를 작성한 뒤 다음 단계로 이동해 주세요.
                  </div>
                )}

                <div className="grid gap-3 sm:grid-cols-2 text-xs">
                  <div className="rounded-lg border border-zinc-200 p-3.5 dark:border-zinc-800 space-y-1.5">
                    <div className="font-bold text-zinc-900 dark:text-white">
                      필수 입력 항목 (4개)
                    </div>
                    <ul className="space-y-1 text-zinc-600 dark:text-zinc-400">
                      <li>• <strong>브랜드 (Brand) *</strong> — Brands 시트 내 활성 브랜드명 (소속 회사 자동 매핑)</li>
                      <li>• <strong>브랜드 SKU (Brand SKU) *</strong> — 소속 회사 내 고유 상품 코드 (중복 자동 제외)</li>
                      <li>• <strong>영문 제품명 (Product Name EN) *</strong> — 공식 영문 상품명</li>
                      <li>• <strong>카테고리 (1Depth) *</strong> — 대분류 선택 시 2·3Depth 자동 연동</li>
                    </ul>
                  </div>

                  <div className="rounded-lg border border-zinc-200 p-3.5 dark:border-zinc-800 space-y-1.5">
                    <div className="font-bold text-zinc-900 dark:text-white">
                      선택 입력 항목 ({optionalCols}개) 및 안전 등록 정책
                    </div>
                    <ul className="space-y-1 text-zinc-600 dark:text-zinc-400">
                      <li>• <strong>다중 브랜드 지원</strong>: 1개 파일에 여러 브랜드·회사 상품을 함께 등록 가능</li>
                      <li>• <strong>Draft · Hidden 기본 생성</strong>: 자동 선정·트레이딩 전환·리테일러 허브 노출 없음</li>
                      <li>• <strong>기존 상품 보호</strong>: 중복 SKU 행은 건너뛰며 기존 상품/가격을 덮어쓰지 않음</li>
                      <li>• 브랜드 포털 공식 양식(52/86/99열)과 100% 호환됩니다.</li>
                    </ul>
                  </div>
                </div>
              </div>
            )}

            {/* STEP 2: 파일 업로드 */}
            {step === 2 && (
              <div className="space-y-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-1">
                  <h3 className="text-sm font-bold text-zinc-900 dark:text-white">
                    작성 완료된 Excel 파일 업로드 (.xlsx)
                  </h3>
                  <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    최대 {BULK_IMPORT_MAX_ROWS}개 행 · 10 MB 이하 · 포털/어드민 공식 양식 완벽 호환
                  </span>
                </div>

                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDragging(true);
                  }}
                  onDragLeave={() => setIsDragging(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDragging(false);
                    acceptFileSelection(e.dataTransfer.files?.[0]);
                  }}
                  onClick={() => fileInputRef.current?.click()}
                  className={`rounded-xl border-2 border-dashed px-6 py-11 text-center transition-colors cursor-pointer ${
                    isDragging
                      ? "border-zinc-900 bg-zinc-100/70 dark:border-white dark:bg-zinc-800/40"
                      : "border-zinc-300 bg-zinc-50/50 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950/40 dark:hover:border-zinc-600"
                  }`}
                >
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                    className="hidden"
                    onChange={(e) => {
                      acceptFileSelection(e.target.files?.[0]);
                      e.target.value = "";
                    }}
                  />
                  <div className="text-2xl mb-2">📊</div>
                  {selectedFile ? (
                    <div className="space-y-1">
                      <p className="text-xs sm:text-sm font-bold text-zinc-900 dark:text-white break-all">
                        {selectedFile.name}
                      </p>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        {(selectedFile.size / 1024).toFixed(1)} KB · 다른 .xlsx 파일로 변경하려면 클릭하거나 드래그하세요
                      </p>
                    </div>
                  ) : (
                    <div className="space-y-1">
                      <p className="text-xs sm:text-sm font-bold text-zinc-800 dark:text-zinc-200">
                        클릭하여 .xlsx 파일을 선택하거나 이곳으로 끌어다 놓으세요
                      </p>
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        &quot;Products&quot; 시트 기준 · 예시 행(EXAMPLE-SKU-001)은 자동 제외됩니다
                      </p>
                    </div>
                  )}
                </div>
              </div>
            )}

            {/* STEP 3: 데이터 검증 */}
            {step === 3 && previewResult?.summary && (
              <div className="space-y-2.5">
                {/* Summary KPI Strip */}
                <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-xs">
                  <div className="rounded-lg border border-zinc-200 bg-zinc-50 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-950">
                    <div className="text-[10px] text-zinc-500">전체 행</div>
                    <div className="text-base font-bold text-zinc-900 dark:text-white">
                      {previewResult.summary.totalRows}
                    </div>
                  </div>
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3 py-2 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                    <div className="text-[10px] text-emerald-700 dark:text-emerald-400">정상 (등록 가능)</div>
                    <div className="text-base font-bold text-emerald-700 dark:text-emerald-300">
                      {previewResult.summary.validRows}
                    </div>
                  </div>
                  <div className="rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 dark:border-amber-900/60 dark:bg-amber-950/30">
                    <div className="text-[10px] text-amber-700 dark:text-amber-400">경고 (등록 가능)</div>
                    <div className="text-base font-bold text-amber-700 dark:text-amber-300">
                      {previewResult.summary.warningRows}
                    </div>
                  </div>
                  <div className="rounded-lg border border-orange-200 bg-orange-50/70 px-3 py-2 dark:border-orange-900/60 dark:bg-orange-950/30">
                    <div className="text-[10px] text-orange-700 dark:text-orange-400">중복 (건너뜀)</div>
                    <div className="text-base font-bold text-orange-700 dark:text-orange-300">
                      {previewResult.summary.duplicateRows}
                    </div>
                  </div>
                  <div className="rounded-lg border border-rose-200 bg-rose-50/70 px-3 py-2 dark:border-rose-900/60 dark:bg-rose-950/30">
                    <div className="text-[10px] text-rose-700 dark:text-rose-400">오류 (제외)</div>
                    <div className="text-base font-bold text-rose-700 dark:text-rose-300">
                      {previewResult.summary.invalidRows}
                    </div>
                  </div>
                </div>

                {/* Filter Tabs + Annotated Workbook Download */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1">
                    {(
                      [
                        { id: "ALL", label: `전체 (${previewResult.summary.totalRows})` },
                        { id: "VALID", label: `정상 (${previewResult.summary.validRows})` },
                        { id: "WARNING", label: `경고 (${previewResult.summary.warningRows})` },
                        { id: "DUPLICATE", label: `중복 (${previewResult.summary.duplicateRows})` },
                        { id: "INVALID", label: `오류 (${previewResult.summary.invalidRows})` },
                      ] as { id: PreviewFilter; label: string }[]
                    ).map((tab) => (
                      <button
                        key={tab.id}
                        type="button"
                        onClick={() => {
                          setPreviewFilter(tab.id);
                          setPreviewPage(1);
                        }}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-bold transition-colors cursor-pointer ${
                          previewFilter === tab.id
                            ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-950"
                            : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-800 dark:text-zinc-300"
                        }`}
                      >
                        {tab.label}
                      </button>
                    ))}
                  </div>

                  {previewResult.summary.invalidRows > 0 && (
                    <button
                      type="button"
                      onClick={handleDownloadAnnotatedWorkbook}
                      disabled={isDownloadingAnnotatedWorkbook}
                      className="rounded-md border border-rose-300 bg-rose-50 px-2.5 py-1 text-[11px] font-bold text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300 cursor-pointer disabled:opacity-50"
                    >
                      {isDownloadingAnnotatedWorkbook ? "생성 중..." : "⬇ 오류 표시 Excel 받기"}
                    </button>
                  )}
                </div>

                {/* Validation Table */}
                <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
                  <table className="w-full text-left text-[11px] border-collapse">
                    <thead className="bg-zinc-50 dark:bg-zinc-950 text-zinc-500 border-b border-zinc-200 dark:border-zinc-800">
                      <tr>
                        <th className="px-2.5 py-2 font-bold w-12">행</th>
                        <th className="px-2.5 py-2 font-bold w-20">상태</th>
                        <th className="px-2.5 py-2 font-bold">브랜드 / 소속 회사</th>
                        <th className="px-2.5 py-2 font-bold">브랜드 SKU</th>
                        <th className="px-2.5 py-2 font-bold">영문 제품명</th>
                        <th className="px-2.5 py-2 font-bold">검증 상세 (컬럼 · 사유)</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                      {pagedPreviewRows.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-3 py-6 text-center text-zinc-400">
                            해당 조건에 일치하는 행이 없습니다.
                          </td>
                        </tr>
                      ) : (
                        pagedPreviewRows.map((row) => (
                          <tr
                            key={row.excelRowNumber}
                            className={
                              row.status === "INVALID"
                                ? "bg-rose-50/40 dark:bg-rose-950/15"
                                : row.status === "WARNING"
                                ? "bg-amber-50/40 dark:bg-amber-950/15"
                                : ""
                            }
                          >
                            <td className="px-2.5 py-2 font-mono font-bold text-zinc-600 dark:text-zinc-400">
                              {row.excelRowNumber}
                            </td>
                            <td className="px-2.5 py-2">
                              <span
                                className={`inline-block rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                  row.status === "VALID"
                                    ? "bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                    : row.status === "WARNING"
                                    ? "bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                                    : row.isDuplicateError
                                    ? "bg-orange-100 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300"
                                    : "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                }`}
                              >
                                {row.status === "VALID"
                                  ? "정상"
                                  : row.status === "WARNING"
                                  ? "경고"
                                  : row.isDuplicateError
                                  ? "중복"
                                  : "오류"}
                              </span>
                            </td>
                            <td className="px-2.5 py-2">
                              <div className="font-semibold text-zinc-900 dark:text-zinc-100 truncate max-w-[140px]">
                                {row.payload?.brand_name || row.rawBrand || "-"}
                              </div>
                              {row.payload?.company_name && (
                                <div className="text-[10px] text-zinc-500 truncate max-w-[140px]">
                                  {row.payload.company_name}
                                </div>
                              )}
                            </td>
                            <td className="px-2.5 py-2 font-mono text-zinc-800 dark:text-zinc-200">
                              {row.rawManufactureSku || "-"}
                            </td>
                            <td className="px-2.5 py-2 text-zinc-700 dark:text-zinc-300 truncate max-w-[160px]">
                              {row.rawProductNameEn || "-"}
                            </td>
                            <td className="px-2.5 py-2">
                              {row.errorDetails.length > 0 ? (
                                <ul className="space-y-0.5 text-rose-700 dark:text-rose-300">
                                  {row.errorDetails.slice(0, 2).map((d, i) => (
                                    <li key={i} className="break-words">
                                      <span className="font-bold">[{d.columnHeader}]</span> {d.reason}
                                    </li>
                                  ))}
                                  {row.errorDetails.length > 2 && (
                                    <li className="text-[10px] text-rose-500">
                                      외 {row.errorDetails.length - 2}건 추가 오류
                                    </li>
                                  )}
                                </ul>
                              ) : row.warningDetails.length > 0 ? (
                                <ul className="space-y-0.5 text-amber-700 dark:text-amber-300">
                                  {row.warningDetails.slice(0, 2).map((d, i) => (
                                    <li key={i} className="break-words">
                                      <span className="font-bold">[{d.columnHeader}]</span> {d.reason}
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <span className="text-emerald-600 dark:text-emerald-400">
                                  검증 통과 ({row.normalizedCategoryPath || "카테고리 확인됨"})
                                </span>
                              )}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>

                {/* Pagination */}
                {totalPreviewPages > 1 && (
                  <div className="flex items-center justify-between text-[11px] text-zinc-500">
                    <span>
                      페이지 {safePreviewPage} / {totalPreviewPages} (총 {filteredPreviewRows.length}행)
                    </span>
                    <div className="flex gap-1">
                      <button
                        type="button"
                        disabled={safePreviewPage <= 1}
                        onClick={() => setPreviewPage((p) => Math.max(1, p - 1))}
                        className="rounded border border-zinc-200 px-2 py-0.5 disabled:opacity-40 dark:border-zinc-700 cursor-pointer"
                      >
                        이전
                      </button>
                      <button
                        type="button"
                        disabled={safePreviewPage >= totalPreviewPages}
                        onClick={() => setPreviewPage((p) => Math.min(totalPreviewPages, p + 1))}
                        className="rounded border border-zinc-200 px-2 py-0.5 disabled:opacity-40 dark:border-zinc-700 cursor-pointer"
                      >
                        다음
                      </button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* STEP 4: 등록 확인 */}
            {step === 4 && previewResult?.summary && (
              <div className="space-y-3">
                <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-950/40 space-y-1.5 text-xs">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-sm font-bold text-zinc-900 dark:text-white">
                      신규 Draft 상품 {importableRows.length}건 등록 최종 확인
                    </h3>
                    <span className="rounded bg-zinc-200/80 px-2 py-0.5 text-[11px] font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200">
                      {uniqueResolvedCompanies.size}개 회사 · {uniqueResolvedBrands.size}개 브랜드
                    </span>
                  </div>
                  <p className="text-zinc-600 dark:text-zinc-400">
                    등록 확정 시 아래 정상 상품들은 <strong>임시 등록(Draft)</strong> 및{" "}
                    <strong>리테일러 비노출(Hidden)</strong> 상태로만 생성됩니다. 자동 선정·트레이딩 전환·리테일러 허브 노출은 수행되지 않으며, 기존 상품 및 가격은 변경되지 않습니다.
                  </p>
                </div>

                {/* Valid New Products Preview */}
                <div className="space-y-1.5">
                  <div className="text-xs font-bold text-zinc-800 dark:text-zinc-200">
                    등록 예정 신규 상품 ({importableRows.length}건)
                  </div>
                  <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
                    <table className="w-full text-left text-[11px] border-collapse">
                      <thead className="bg-zinc-50 dark:bg-zinc-950 text-zinc-500 border-b border-zinc-200 dark:border-zinc-800">
                        <tr>
                          <th className="px-2.5 py-1.5 font-bold w-12">행</th>
                          <th className="px-2.5 py-1.5 font-bold">소속 회사</th>
                          <th className="px-2.5 py-1.5 font-bold">브랜드</th>
                          <th className="px-2.5 py-1.5 font-bold">브랜드 SKU</th>
                          <th className="px-2.5 py-1.5 font-bold">영문 제품명</th>
                          <th className="px-2.5 py-1.5 font-bold">카테고리</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                        {pagedConfirmRows.map((row) => (
                          <tr key={row.excelRowNumber}>
                            <td className="px-2.5 py-1.5 font-mono text-zinc-500">{row.excelRowNumber}</td>
                            <td className="px-2.5 py-1.5 text-zinc-600 dark:text-zinc-400 truncate max-w-[130px]">
                              {row.payload?.company_name || "-"}
                            </td>
                            <td className="px-2.5 py-1.5 font-semibold text-zinc-900 dark:text-white truncate max-w-[120px]">
                              {row.payload?.brand_name || row.rawBrand}
                            </td>
                            <td className="px-2.5 py-1.5 font-mono text-zinc-800 dark:text-zinc-200">
                              {row.payload?.manufacture_sku}
                            </td>
                            <td className="px-2.5 py-1.5 text-zinc-700 dark:text-zinc-300 truncate max-w-[180px]">
                              {row.payload?.name_en}
                            </td>
                            <td className="px-2.5 py-1.5 text-zinc-500 truncate max-w-[140px]">
                              {row.normalizedCategoryPath || "-"}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                  {totalConfirmPages > 1 && (
                    <div className="flex items-center justify-between text-[11px] text-zinc-500">
                      <span>
                        페이지 {safeConfirmPage} / {totalConfirmPages}
                      </span>
                      <div className="flex gap-1">
                        <button
                          type="button"
                          disabled={safeConfirmPage <= 1}
                          onClick={() => setConfirmPage((p) => Math.max(1, p - 1))}
                          className="rounded border border-zinc-200 px-2 py-0.5 disabled:opacity-40 dark:border-zinc-700 cursor-pointer"
                        >
                          이전
                        </button>
                        <button
                          type="button"
                          disabled={safeConfirmPage >= totalConfirmPages}
                          onClick={() => setConfirmPage((p) => Math.min(totalConfirmPages, p + 1))}
                          className="rounded border border-zinc-200 px-2 py-0.5 disabled:opacity-40 dark:border-zinc-700 cursor-pointer"
                        >
                          다음
                        </button>
                      </div>
                    </div>
                  )}
                </div>

                {/* Skipped Rows Disclosure */}
                {skippedRowsPreview.length > 0 && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 dark:border-amber-900/60 dark:bg-amber-950/20 space-y-1.5 text-xs">
                    <div className="font-bold text-amber-800 dark:text-amber-300">
                      건너뛸 행 안내 ({skippedRowsPreview.length}건 — 중복 {previewResult.summary.duplicateRows}건 · 오류 {previewResult.summary.validationErrorRows}건)
                    </div>
                    <ul className="space-y-1 text-[11px] text-amber-900/90 dark:text-amber-200/90 max-h-28 overflow-y-auto">
                      {skippedRowsPreview.slice(0, 10).map((row) => (
                        <li key={row.excelRowNumber}>
                          <strong>{row.excelRowNumber}행</strong> ({row.rawManufactureSku || "SKU 미입력"}):{" "}
                          {row.errors[0]}
                        </li>
                      ))}
                      {skippedRowsPreview.length > 10 && (
                        <li className="font-semibold">외 {skippedRowsPreview.length - 10}건 추가 제외</li>
                      )}
                    </ul>
                  </div>
                )}
              </div>
            )}

            {/* STEP 5: 등록 결과 */}
            {step === 5 && importResult && (
              <div className="space-y-3">
                {/* Result KPI Strip */}
                <div className="grid grid-cols-3 gap-2.5 text-xs">
                  <div className="rounded-lg border border-emerald-200 bg-emerald-50/80 p-3 dark:border-emerald-900/60 dark:bg-emerald-950/30">
                    <div className="text-[11px] text-emerald-700 dark:text-emerald-400">등록 성공 (Draft)</div>
                    <div className="text-xl font-bold text-emerald-700 dark:text-emerald-300">
                      {importResult.createdCount}건
                    </div>
                  </div>
                  <div className="rounded-lg border border-orange-200 bg-orange-50/80 p-3 dark:border-orange-900/60 dark:bg-orange-950/30">
                    <div className="text-[11px] text-orange-700 dark:text-orange-400">중복 건너뜀</div>
                    <div className="text-xl font-bold text-orange-700 dark:text-orange-300">
                      {importResult.duplicateCount}건
                    </div>
                  </div>
                  <div className="rounded-lg border border-rose-200 bg-rose-50/80 p-3 dark:border-rose-900/60 dark:bg-rose-950/30">
                    <div className="text-[11px] text-rose-700 dark:text-rose-400">오류 제외 / 실패</div>
                    <div className="text-xl font-bold text-rose-700 dark:text-rose-300">
                      {importResult.validationErrorCount}건
                    </div>
                  </div>
                </div>

                {/* Metadata & Media Progress Strip */}
                <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 px-3.5 py-2.5 text-[11px] dark:border-zinc-800 dark:bg-zinc-950/40 flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-3 text-zinc-600 dark:text-zinc-400">
                    {importResult.batchId && (
                      <span>
                        배치 ID: <code className="font-mono font-bold">{importResult.batchId.slice(0, 8)}</code>
                      </span>
                    )}
                    <span>공통속성 {importResult.commonAttributesSavedCount}건</span>
                    <span>영상 {importResult.videosImportedCount}건</span>
                    {imagesImportedCount > 0 && <span>이미지 {imagesImportedCount}장 저장</span>}
                    {duplicateImagesSkippedCount > 0 && (
                      <span>중복 이미지 {duplicateImagesSkippedCount}건 제외</span>
                    )}
                  </div>

                  {(rejectedList.length > 0 || mediaFailures.length > 0) && (
                    <button
                      type="button"
                      onClick={handleDownloadCombinedReport}
                      disabled={isDownloadingReport}
                      className="rounded-md bg-zinc-900 px-3 py-1 text-[11px] font-bold text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 cursor-pointer disabled:opacity-50"
                    >
                      {isDownloadingReport ? "생성 중..." : "⬇ 결과·오류 리포트 다운로드 (.xlsx)"}
                    </button>
                  )}
                </div>

                {isIngestingMedia && (
                  <div className="rounded-lg border border-blue-200 bg-blue-50/80 px-3.5 py-2.5 text-xs text-blue-800 dark:border-blue-900/60 dark:bg-blue-950/30 dark:text-blue-300">
                    외부 이미지 안전 수집 중... ({mediaProgress.done} / {mediaProgress.total}개 상품 처리됨)
                  </div>
                )}

                {!isIngestingMedia && retryMediaTasks.length > 0 && (
                  <div className="flex items-center justify-between rounded-lg border border-amber-200 bg-amber-50/80 px-3.5 py-2 text-xs text-amber-800 dark:border-amber-900/60 dark:bg-amber-950/30 dark:text-amber-300">
                    <span>일부 외부 이미지 다운로드에 실패했습니다 ({retryMediaTasks.length}개 상품).</span>
                    <button
                      type="button"
                      onClick={handleRetryFailedMedia}
                      className="rounded-md bg-amber-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-amber-800 cursor-pointer"
                    >
                      실패 이미지 재시도
                    </button>
                  </div>
                )}

                {/* Result Details Tabs */}
                {(rejectedList.length > 0 || mediaFailures.length > 0) && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => setResultTab("SKIPPED_ERRORS")}
                        className={`rounded-md px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                          resultTab === "SKIPPED_ERRORS"
                            ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-950"
                            : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                        }`}
                      >
                        건너뜀 / 오류 행 ({rejectedList.length})
                      </button>
                      {mediaFailures.length > 0 && (
                        <button
                          type="button"
                          onClick={() => setResultTab("MEDIA_FAILURES")}
                          className={`rounded-md px-2.5 py-1 text-[11px] font-bold cursor-pointer ${
                            resultTab === "MEDIA_FAILURES"
                              ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-950"
                              : "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300"
                          }`}
                        >
                          미디어 실패 ({mediaFailures.length})
                        </button>
                      )}
                    </div>

                    {resultTab === "SKIPPED_ERRORS" ? (
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
                        <table className="w-full text-left text-[11px] border-collapse">
                          <thead className="bg-zinc-50 dark:bg-zinc-950 text-zinc-500 border-b border-zinc-200 dark:border-zinc-800">
                            <tr>
                              <th className="px-2.5 py-1.5 font-bold w-12">행</th>
                              <th className="px-2.5 py-1.5 font-bold w-16">구분</th>
                              <th className="px-2.5 py-1.5 font-bold">SKU</th>
                              <th className="px-2.5 py-1.5 font-bold">사유</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                            {pagedErrorRows.map((item, idx) => (
                              <tr key={`${item.excelRowNumber}-${idx}`}>
                                <td className="px-2.5 py-1.5 font-mono text-zinc-500">
                                  {item.excelRowNumber}
                                </td>
                                <td className="px-2.5 py-1.5">
                                  <span
                                    className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                                      item.isDuplicate
                                        ? "bg-orange-100 text-orange-700 dark:bg-orange-950/60 dark:text-orange-300"
                                        : "bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                                    }`}
                                  >
                                    {item.isDuplicate ? "중복" : "오류"}
                                  </span>
                                </td>
                                <td className="px-2.5 py-1.5 font-mono">{item.manufactureSku || "-"}</td>
                                <td className="px-2.5 py-1.5 text-zinc-700 dark:text-zinc-300 break-words">
                                  {item.errorReason}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    ) : (
                      <div className="rounded-lg border border-zinc-200 dark:border-zinc-800 overflow-x-auto">
                        <table className="w-full text-left text-[11px] border-collapse">
                          <thead className="bg-zinc-50 dark:bg-zinc-950 text-zinc-500 border-b border-zinc-200 dark:border-zinc-800">
                            <tr>
                              <th className="px-2.5 py-1.5 font-bold w-12">행</th>
                              <th className="px-2.5 py-1.5 font-bold">SKU</th>
                              <th className="px-2.5 py-1.5 font-bold">컬럼</th>
                              <th className="px-2.5 py-1.5 font-bold">실패 사유</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800/80">
                            {pagedMediaFailures.map((item, idx) => (
                              <tr key={`${item.excelRowNumber}-${item.slotNumber}-${idx}`}>
                                <td className="px-2.5 py-1.5 font-mono text-zinc-500">
                                  {item.excelRowNumber}
                                </td>
                                <td className="px-2.5 py-1.5 font-mono">{item.manufactureSku}</td>
                                <td className="px-2.5 py-1.5">{item.columnHeader}</td>
                                <td className="px-2.5 py-1.5 text-zinc-700 dark:text-zinc-300 break-words">
                                  {item.errorReason}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}

                    {resultTab === "SKIPPED_ERRORS" && totalErrorPages > 1 && (
                      <div className="flex items-center justify-end gap-1 text-[11px]">
                        <button
                          type="button"
                          disabled={safeErrorPage <= 1}
                          onClick={() => setErrorPage((p) => Math.max(1, p - 1))}
                          className="rounded border border-zinc-200 px-2 py-0.5 disabled:opacity-40 dark:border-zinc-700 cursor-pointer"
                        >
                          이전
                        </button>
                        <span className="px-1.5 text-zinc-500">
                          {safeErrorPage} / {totalErrorPages}
                        </span>
                        <button
                          type="button"
                          disabled={safeErrorPage >= totalErrorPages}
                          onClick={() => setErrorPage((p) => Math.min(totalErrorPages, p + 1))}
                          className="rounded border border-zinc-200 px-2 py-0.5 disabled:opacity-40 dark:border-zinc-700 cursor-pointer"
                        >
                          다음
                        </button>
                      </div>
                    )}

                    {resultTab === "MEDIA_FAILURES" && totalMediaFailPages > 1 && (
                      <div className="flex items-center justify-end gap-1 text-[11px]">
                        <button
                          type="button"
                          disabled={safeMediaFailPage <= 1}
                          onClick={() => setMediaFailurePage((p) => Math.max(1, p - 1))}
                          className="rounded border border-zinc-200 px-2 py-0.5 disabled:opacity-40 dark:border-zinc-700 cursor-pointer"
                        >
                          이전
                        </button>
                        <span className="px-1.5 text-zinc-500">
                          {safeMediaFailPage} / {totalMediaFailPages}
                        </span>
                        <button
                          type="button"
                          disabled={safeMediaFailPage >= totalMediaFailPages}
                          onClick={() =>
                            setMediaFailurePage((p) => Math.min(totalMediaFailPages, p + 1))
                          }
                          className="rounded border border-zinc-200 px-2 py-0.5 disabled:opacity-40 dark:border-zinc-700 cursor-pointer"
                        >
                          다음
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Footer Controls */}
        <div className="flex items-center justify-between gap-3 border-t border-zinc-200 bg-zinc-50/70 px-5 py-3 dark:border-zinc-800 dark:bg-zinc-950/50 shrink-0">
          <div>
            {step === 2 && (
              <button
                type="button"
                onClick={() => {
                  setErrorBanner(null);
                  setStep(1);
                }}
                disabled={isBusy}
                className="rounded-lg border border-zinc-300 px-3.5 py-2 text-xs font-bold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40"
              >
                ← 이전
              </button>
            )}
            {step === 3 && (
              <button
                type="button"
                onClick={() => {
                  setErrorBanner(null);
                  setStep(2);
                }}
                disabled={isBusy}
                className="rounded-lg border border-zinc-300 px-3.5 py-2 text-xs font-bold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40"
              >
                ← 파일 다시 선택
              </button>
            )}
            {step === 4 && (
              <button
                type="button"
                onClick={() => {
                  setErrorBanner(null);
                  setStep(3);
                }}
                disabled={isBusy}
                className="rounded-lg border border-zinc-300 px-3.5 py-2 text-xs font-bold text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-300 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40"
              >
                ← 검증 결과로
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {step < 5 && (
              <button
                type="button"
                onClick={handleClose}
                disabled={isBusy}
                className="rounded-lg border border-zinc-300 px-3.5 py-2 text-xs font-bold text-zinc-600 hover:bg-zinc-100 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800 cursor-pointer disabled:opacity-40"
              >
                취소
              </button>
            )}

            {step === 1 && (
              <button
                type="button"
                onClick={() => {
                  setErrorBanner(null);
                  setStep(2);
                }}
                className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-bold text-white hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-100 cursor-pointer"
              >
                다음: 파일 업로드 →
              </button>
            )}

            {step === 2 && (
              <button
                type="button"
                onClick={handleValidateFile}
                disabled={!selectedFile || isValidating}
                className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-100 cursor-pointer"
              >
                {isValidating ? "서버 검증 중..." : "데이터 검증 실행 →"}
              </button>
            )}

            {step === 3 && (
              <button
                type="button"
                onClick={() => {
                  setErrorBanner(null);
                  setConfirmPage(1);
                  setStep(4);
                }}
                disabled={!previewResult?.summary || previewResult.summary.importableRows === 0}
                className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-100 cursor-pointer"
              >
                다음: 등록 확인 ({previewResult?.summary?.importableRows ?? 0}건) →
              </button>
            )}

            {step === 4 && (
              <button
                type="button"
                onClick={handleConfirmImport}
                disabled={isSubmitting || importableRows.length === 0}
                className="rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-40 cursor-pointer shadow-xs"
              >
                {isSubmitting ? "등록 처리 중..." : `${importableRows.length}건 Draft 등록 확정`}
              </button>
            )}

            {step === 5 && (
              <button
                type="button"
                onClick={handleClose}
                disabled={isBusy}
                className="rounded-lg bg-zinc-900 px-4 py-2 text-xs font-bold text-white hover:bg-zinc-800 disabled:opacity-40 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-100 cursor-pointer"
              >
                완료 및 목록 새로고침
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
