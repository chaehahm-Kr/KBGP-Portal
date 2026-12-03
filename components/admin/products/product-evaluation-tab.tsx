"use client";

import React, {
  useState,
  useEffect,
  useMemo,
  useCallback,
  forwardRef,
  useImperativeHandle,
} from "react";
import {
  EVALUATION_GRADES,
  EVALUATION_RECOMMENDATIONS,
  EVALUATION_REGULATORY_STATUSES,
  EVALUATION_TOTAL_CRITERIA_COUNT,
  type EvaluationCategoryId,
  type EvaluationComplianceReference,
  type EvaluationConflictMetadata,
  type EvaluationCriterionId,
  type EvaluationErrorCode,
  type EvaluationGrade,
  type EvaluationItemInput,
  type EvaluationRecommendation,
  type EvaluationRegulatoryStatus,
  type EvaluationSaveMode,
  type EvaluationStatus,
  type EvaluationValidationIssue,
  type GetProductEvaluationResponse,
  type ProductEvaluationRecord,
} from "@/lib/evaluation/types";
import {
  EVALUATION_CATEGORIES,
  EVALUATION_CRITERIA,
  EVALUATION_CRITERIA_BY_CATEGORY,
  EVALUATION_RECOMMENDATION_META,
  EVALUATION_REGULATORY_STATUS_LABELS,
  EVALUATION_STATUS_LABELS,
  getAdvisoryRecommendationForScore,
} from "@/lib/evaluation/rubric";
import {
  buildEmptyProductEvaluation,
  calculateCriterionScore,
  computeEvaluationScores,
  formatEvaluationScore,
  validateEvaluationSaveInput,
} from "@/lib/evaluation/scoring";
import {
  adminGetProductEvaluation,
  adminSaveProductEvaluation,
  adminUpdateEvaluationRegulatoryStatus,
} from "@/lib/evaluation/actions";
import { formatEasternDateTime } from "@/lib/utils/timezone";
import { EvaluationCriterionInfo } from "./evaluation-criterion-info";

export interface ProductEvaluationTabHandle {
  saveDraft: () => Promise<{ success: boolean; error?: string }>;
  discardChanges: () => void;
}

export interface ProductEvaluationTabProps {
  productId: string;
  initialData?: GetProductEvaluationResponse | null;
  initialLoadError?: { errorCode: EvaluationErrorCode; error: string } | null;
  onDirtyChange?: (isDirty: boolean) => void;
  onOpenComplianceTab?: () => void;
  // KSN-EVAL-006 Improvement 4: Single Source of Truth Product Statuses
  selectionStatus?: string;
  tradingStatus?: string;
  onUpdateProductStatus?: (
    field: "selection_status" | "trading_status",
    value: string
  ) => Promise<{ ok: boolean; error?: string }>;
  isUpdatingProductStatus?: boolean;
  productStatusFeedback?: { kind: "success" | "error"; message: string } | null;
}

export type EvaluationFeedbackKind =
  | "idle"
  | "saving"
  | "success"
  | "validation"
  | "auth"
  | "conflict"
  | "network_or_db";

export interface EvaluationFeedbackState {
  kind: EvaluationFeedbackKind;
  errorCode?: EvaluationErrorCode;
  message: string;
  missingCriteriaIds?: EvaluationCriterionId[];
  issues?: EvaluationValidationIssue[];
  conflict?: EvaluationConflictMetadata;
}

export function classifyEvaluationErrorCode(code: EvaluationErrorCode): EvaluationFeedbackKind {
  switch (code) {
    case "UNAUTHORIZED":
    case "FORBIDDEN":
      return "auth";
    case "CONFLICT":
      return "conflict";
    case "VALIDATION_ERROR":
    case "INCOMPLETE_CRITERIA":
    case "MISSING_OVERALL_COMMENT":
    case "MISSING_RECOMMENDATION":
    case "INVALID_REGULATORY_STATUS":
      return "validation";
    case "PRODUCT_NOT_FOUND":
    case "DATABASE_ERROR":
    default:
      return "network_or_db";
  }
}

export function buildDraftItemsFromRecord(
  record: ProductEvaluationRecord
): Record<EvaluationCriterionId, EvaluationItemInput> {
  const map = {} as Record<EvaluationCriterionId, EvaluationItemInput>;
  for (const c of EVALUATION_CRITERIA) {
    const stored = record.itemScores[c.id];
    map[c.id] = {
      grade: stored?.grade ?? null,
      memo: stored?.memo ?? "",
    };
  }
  return map;
}

export function computeEvaluationDirtyState(
  saved: ProductEvaluationRecord,
  draftItems: Record<EvaluationCriterionId, EvaluationItemInput>,
  overallComment: string,
  recommendation: EvaluationRecommendation | null
): boolean {
  const savedComment = (saved.overallComment ?? "").trim();
  if (overallComment.trim() !== savedComment) return true;
  if ((recommendation ?? null) !== (saved.recommendation ?? null)) return true;

  for (const c of EVALUATION_CRITERIA) {
    const stored = saved.itemScores[c.id];
    const current = draftItems[c.id];
    const storedGrade = stored?.grade ?? null;
    const currentGrade = current?.grade ?? null;
    if (storedGrade !== currentGrade) return true;
    const storedMemo = (stored?.memo ?? "").trim();
    const currentMemo = (current?.memo ?? "").trim();
    if (storedMemo !== currentMemo) return true;
  }
  return false;
}

const EMPTY_COMPLIANCE_REF: EvaluationComplianceReference = {
  exists: false,
  usClassification: null,
  otcApplicability: null,
  mocraListingStatus: null,
  otcListingStatus: null,
  drugFactsStatus: null,
  verificationStatus: null,
  importReadinessStatus: null,
  primaryFacilityCount: 0,
  updatedAt: null,
};

const STATUS_BADGE_CLASSES: Record<EvaluationStatus, string> = {
  NOT_EVALUATED:
    "bg-zinc-100 text-zinc-700 border-zinc-200 dark:bg-zinc-800 dark:text-zinc-300 dark:border-zinc-700",
  IN_PROGRESS:
    "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/70",
  COMPLETED:
    "bg-emerald-50 text-emerald-800 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/70",
};

const GRADE_SELECTED_CLASSES: Record<EvaluationGrade, string> = {
  A: "bg-emerald-600 text-white border-emerald-500 shadow-sm",
  B: "bg-sky-600 text-white border-sky-500 shadow-sm",
  C: "bg-amber-600 text-white border-amber-500 shadow-sm",
  D: "bg-orange-600 text-white border-orange-500 shadow-sm",
  F: "bg-rose-600 text-white border-rose-500 shadow-sm",
};

const REG_STATUS_BUTTON_CLASSES: Record<
  EvaluationRegulatoryStatus,
  { active: string; inactive: string }
> = {
  PENDING: {
    active:
      "bg-zinc-800 text-white border-zinc-600 dark:bg-zinc-200 dark:text-zinc-950 dark:border-white shadow-sm",
    inactive:
      "bg-white text-zinc-600 border-zinc-200 hover:border-zinc-400 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-800 dark:hover:border-zinc-600",
  },
  PASS: {
    active:
      "bg-emerald-600 text-white border-emerald-500 shadow-sm",
    inactive:
      "bg-white text-zinc-600 border-zinc-200 hover:border-emerald-400 hover:text-emerald-700 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-800 dark:hover:border-emerald-600 dark:hover:text-emerald-300",
  },
  FAIL: {
    active:
      "bg-rose-600 text-white border-rose-500 shadow-sm",
    inactive:
      "bg-white text-zinc-600 border-zinc-200 hover:border-rose-400 hover:text-rose-700 dark:bg-zinc-950 dark:text-zinc-400 dark:border-zinc-800 dark:hover:border-rose-600 dark:hover:text-rose-300",
  },
};

function formatComplianceToken(val: string | null | undefined): string {
  if (!val) return "—";
  return val.replace(/_/g, " ");
}

export const ProductEvaluationTab = forwardRef<
  ProductEvaluationTabHandle,
  ProductEvaluationTabProps
>(function ProductEvaluationTab(
  {
    productId,
    initialData = null,
    initialLoadError = null,
    onDirtyChange,
    onOpenComplianceTab,
    selectionStatus,
    tradingStatus,
    onUpdateProductStatus,
    isUpdatingProductStatus = false,
    productStatusFeedback = null,
  },
  ref
) {
  const initialRecord = useMemo(
    () => initialData?.evaluation ?? buildEmptyProductEvaluation(productId),
    [initialData, productId]
  );

  const [savedRecord, setSavedRecord] = useState<ProductEvaluationRecord>(initialRecord);
  const [complianceRef, setComplianceRef] = useState<EvaluationComplianceReference>(
    initialData?.complianceReference ?? EMPTY_COMPLIANCE_REF
  );
  const [isLoadingInitial, setIsLoadingInitial] = useState<boolean>(
    !initialData && !initialLoadError
  );

  const [draftItems, setDraftItems] = useState<Record<EvaluationCriterionId, EvaluationItemInput>>(
    () => buildDraftItemsFromRecord(initialRecord)
  );
  const [overallComment, setOverallComment] = useState<string>(
    initialRecord.overallComment ?? ""
  );
  const [recommendation, setRecommendation] = useState<EvaluationRecommendation | null>(
    initialRecord.recommendation ?? null
  );

  const [expandedCategories, setExpandedCategories] = useState<Record<EvaluationCategoryId, boolean>>(
    () => ({
      CUSTOMER_FIT: true,
      PRICE_COMPETITIVENESS: false,
      PRODUCT_DIFFERENTIATION: false,
      SUPPLY_STABILITY: false,
      OPERATIONAL_FIT: false,
      US_COMPLIANCE_READINESS: false,
    })
  );

  const [isSaving, setIsSaving] = useState(false);
  const [savingMode, setSavingMode] = useState<EvaluationSaveMode | null>(null);
  const [isUpdatingRegulatory, setIsUpdatingRegulatory] = useState(false);
  const [isReloadingLatest, setIsReloadingLatest] = useState(false);

  const [feedback, setFeedback] = useState<EvaluationFeedbackState>(() =>
    initialLoadError
      ? {
          kind: classifyEvaluationErrorCode(initialLoadError.errorCode),
          errorCode: initialLoadError.errorCode,
          message: initialLoadError.error,
        }
      : { kind: "idle", message: "" }
  );

  // Load evaluation on mount if initialData was not supplied by the server page
  useEffect(() => {
    if (initialData || initialLoadError) return;
    let active = true;
    setIsLoadingInitial(true);

    adminGetProductEvaluation(productId)
      .then((res) => {
        if (!active) return;
        if (res.ok) {
          setSavedRecord(res.data.evaluation);
          setComplianceRef(res.data.complianceReference);
          setDraftItems(buildDraftItemsFromRecord(res.data.evaluation));
          setOverallComment(res.data.evaluation.overallComment ?? "");
          setRecommendation(res.data.evaluation.recommendation ?? null);
          setFeedback({ kind: "idle", message: "" });
        } else {
          setFeedback({
            kind: classifyEvaluationErrorCode(res.errorCode),
            errorCode: res.errorCode,
            message: res.error,
          });
        }
      })
      .catch(() => {
        if (!active) return;
        setFeedback({
          kind: "network_or_db",
          errorCode: "DATABASE_ERROR",
          message: "평가 데이터를 불러오는 중 네트워크 오류가 발생했습니다.",
        });
      })
      .finally(() => {
        if (active) setIsLoadingInitial(false);
      });

    return () => {
      active = false;
    };
  }, [productId, initialData, initialLoadError]);

  const liveComputed = useMemo(() => computeEvaluationScores(draftItems), [draftItems]);

  const isDirty = useMemo(
    () => computeEvaluationDirtyState(savedRecord, draftItems, overallComment, recommendation),
    [savedRecord, draftItems, overallComment, recommendation]
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const missingCriteriaSet = useMemo(
    () => new Set<EvaluationCriterionId>(feedback.missingCriteriaIds ?? []),
    [feedback.missingCriteriaIds]
  );

  const hasMissingCommentIssue = useMemo(
    () =>
      feedback.kind === "validation" &&
      (feedback.errorCode === "MISSING_OVERALL_COMMENT" ||
        Boolean(feedback.issues?.some((i) => i.code === "MISSING_OVERALL_COMMENT"))),
    [feedback]
  );

  const hasMissingRecommendationIssue = useMemo(
    () =>
      feedback.kind === "validation" &&
      (feedback.errorCode === "MISSING_RECOMMENDATION" ||
        Boolean(feedback.issues?.some((i) => i.code === "MISSING_RECOMMENDATION"))),
    [feedback]
  );

  const progressPercent = Math.round(
    (liveComputed.completedItemCount / EVALUATION_TOTAL_CRITERIA_COUNT) * 100
  );

  const isScoreFinalized = savedRecord.status === "COMPLETED" && !isDirty;
  const advisoryGuide = useMemo(
    () => getAdvisoryRecommendationForScore(liveComputed.totalScore),
    [liveComputed.totalScore]
  );

  const handleSelectGrade = useCallback(
    (criterionId: EvaluationCriterionId, grade: EvaluationGrade | null) => {
      setDraftItems((prev) => ({
        ...prev,
        [criterionId]: {
          grade,
          memo: prev[criterionId]?.memo ?? "",
        },
      }));
      // Clear criterion missing highlight when graded
      if (grade !== null) {
        setFeedback((prev) => {
          if (prev.kind !== "validation" || !prev.missingCriteriaIds?.includes(criterionId)) {
            return prev;
          }
          const remaining = prev.missingCriteriaIds.filter((id) => id !== criterionId);
          return {
            ...prev,
            missingCriteriaIds: remaining,
          };
        });
      }
    },
    []
  );

  const handleMemoChange = useCallback((criterionId: EvaluationCriterionId, memo: string) => {
    setDraftItems((prev) => ({
      ...prev,
      [criterionId]: {
        grade: prev[criterionId]?.grade ?? null,
        memo,
      },
    }));
  }, []);

  const toggleCategory = useCallback((catId: EvaluationCategoryId) => {
    setExpandedCategories((prev) => ({ ...prev, [catId]: !prev[catId] }));
  }, []);

  const setAllCategoriesExpanded = useCallback((expanded: boolean) => {
    setExpandedCategories({
      CUSTOMER_FIT: expanded,
      PRICE_COMPETITIVENESS: expanded,
      PRODUCT_DIFFERENTIATION: expanded,
      SUPPLY_STABILITY: expanded,
      OPERATIONAL_FIT: expanded,
      US_COMPLIANCE_READINESS: expanded,
    });
  }, []);

  const expandCategoriesForCriteria = useCallback((criteriaIds: EvaluationCriterionId[]) => {
    if (criteriaIds.length === 0) return;
    const missingSet = new Set(criteriaIds);
    setExpandedCategories((prev) => {
      const next = { ...prev };
      for (const c of EVALUATION_CRITERIA) {
        if (missingSet.has(c.id)) {
          next[c.categoryId] = true;
        }
      }
      return next;
    });
  }, []);

  const handleReloadLatest = useCallback(async () => {
    setIsReloadingLatest(true);
    try {
      const res = await adminGetProductEvaluation(productId);
      if (res.ok) {
        setSavedRecord(res.data.evaluation);
        setComplianceRef(res.data.complianceReference);
        setDraftItems(buildDraftItemsFromRecord(res.data.evaluation));
        setOverallComment(res.data.evaluation.overallComment ?? "");
        setRecommendation(res.data.evaluation.recommendation ?? null);
        setFeedback({
          kind: "success",
          message: "최신 평가 데이터를 서버에서 불러왔습니다.",
        });
      } else {
        setFeedback({
          kind: classifyEvaluationErrorCode(res.errorCode),
          errorCode: res.errorCode,
          message: res.error,
        });
      }
    } catch {
      setFeedback({
        kind: "network_or_db",
        errorCode: "DATABASE_ERROR",
        message: "최신 데이터를 불러오는 중 네트워크 오류가 발생했습니다.",
      });
    } finally {
      setIsReloadingLatest(false);
    }
  }, [productId]);

  const handleSave = useCallback(
    async (mode: EvaluationSaveMode) => {
      const payload = {
        productId,
        mode,
        expectedVersion: savedRecord.exists ? savedRecord.version : 0,
        items: draftItems,
        overallComment,
        recommendation,
        regulatoryStatus: savedRecord.regulatoryStatus,
      };

      // Client-side pre-validation using the exact same Foundation validator
      const preCheck = validateEvaluationSaveInput(payload);
      if (!preCheck.ok) {
        if (preCheck.missingCriteriaIds && preCheck.missingCriteriaIds.length > 0) {
          expandCategoriesForCriteria(preCheck.missingCriteriaIds);
        }
        setFeedback({
          kind: "validation",
          errorCode: preCheck.errorCode,
          message: preCheck.error,
          missingCriteriaIds: preCheck.missingCriteriaIds,
          issues: preCheck.issues,
        });
        return { success: false, error: preCheck.error };
      }

      setIsSaving(true);
      setSavingMode(mode);
      setFeedback({
        kind: "saving",
        message: mode === "COMPLETE" ? "평가 완료 저장 중입니다..." : "임시 저장 중입니다...",
      });

      try {
        const res = await adminSaveProductEvaluation(payload);
        if (res.ok) {
          setSavedRecord(res.data);
          setDraftItems(buildDraftItemsFromRecord(res.data));
          setOverallComment(res.data.overallComment ?? "");
          setRecommendation(res.data.recommendation ?? null);
          setFeedback({
            kind: "success",
            message:
              mode === "COMPLETE"
                ? `평가가 완료 저장되었습니다. (확정 점수: ${res.data.formattedTotalScore}점)`
                : "임시 저장이 완료되었습니다.",
          });
          return { success: true };
        } else {
          if (res.missingCriteriaIds && res.missingCriteriaIds.length > 0) {
            expandCategoriesForCriteria(res.missingCriteriaIds);
          }
          // IMPORTANT: On CONFLICT or any error, NEVER discard or overwrite user's unsaved inputs.
          setFeedback({
            kind: classifyEvaluationErrorCode(res.errorCode),
            errorCode: res.errorCode,
            message: res.error,
            missingCriteriaIds: res.missingCriteriaIds,
            issues: res.issues,
            conflict: res.conflict,
          });
          return { success: false, error: res.error };
        }
      } catch {
        const msg = "저장 요청 중 네트워크 또는 서버 오류가 발생했습니다. 입력한 내용은 유지됩니다.";
        setFeedback({
          kind: "network_or_db",
          errorCode: "DATABASE_ERROR",
          message: msg,
        });
        return { success: false, error: msg };
      } finally {
        setIsSaving(false);
        setSavingMode(null);
      }
    },
    [
      productId,
      savedRecord.exists,
      savedRecord.version,
      savedRecord.regulatoryStatus,
      draftItems,
      overallComment,
      recommendation,
      expandCategoriesForCriteria,
    ]
  );

  const handleDiscardChanges = useCallback(() => {
    setDraftItems(buildDraftItemsFromRecord(savedRecord));
    setOverallComment(savedRecord.overallComment ?? "");
    setRecommendation(savedRecord.recommendation ?? null);
    setFeedback({ kind: "idle", message: "" });
  }, [savedRecord]);

  useImperativeHandle(
    ref,
    () => ({
      saveDraft: () => handleSave("DRAFT"),
      discardChanges: handleDiscardChanges,
    }),
    [handleSave, handleDiscardChanges]
  );

  const handleUpdateRegulatoryStatus = useCallback(
    async (nextStatus: EvaluationRegulatoryStatus) => {
      if (isUpdatingRegulatory || nextStatus === savedRecord.regulatoryStatus) return;

      setIsUpdatingRegulatory(true);
      setFeedback({
        kind: "saving",
        message: "평가 규제 판정 상태를 저장 중입니다...",
      });

      try {
        const res = await adminUpdateEvaluationRegulatoryStatus({
          productId,
          regulatoryStatus: nextStatus,
          expectedVersion: savedRecord.exists ? savedRecord.version : 0,
        });

        if (res.ok) {
          // Update server version, regulatory status & audit metadata WITHOUT discarding unsaved form edits!
          setSavedRecord((prev) => ({
            ...prev,
            exists: res.data.exists,
            status: res.data.status,
            regulatoryStatus: res.data.regulatoryStatus,
            regulatoryUpdatedBy: res.data.regulatoryUpdatedBy,
            regulatoryUpdatedAt: res.data.regulatoryUpdatedAt,
            version: res.data.version,
            lastModifiedBy: res.data.lastModifiedBy,
            lastModifiedByName: res.data.lastModifiedByName,
            lastSavedAt: res.data.lastSavedAt,
            updatedAt: res.data.updatedAt,
          }));
          setFeedback({
            kind: "success",
            message: `평가 규제 판정이 "${EVALUATION_REGULATORY_STATUS_LABELS[nextStatus].labelKo}"(으)로 저장되었습니다.`,
          });
        } else {
          setFeedback({
            kind: classifyEvaluationErrorCode(res.errorCode),
            errorCode: res.errorCode,
            message: res.error,
            conflict: res.conflict,
          });
        }
      } catch {
        setFeedback({
          kind: "network_or_db",
          errorCode: "DATABASE_ERROR",
          message: "규제 판정 저장 중 네트워크 또는 서버 오류가 발생했습니다.",
        });
      } finally {
        setIsUpdatingRegulatory(false);
      }
    },
    [
      isUpdatingRegulatory,
      savedRecord.regulatoryStatus,
      savedRecord.exists,
      savedRecord.version,
      productId,
    ]
  );

  if (isLoadingInitial) {
    return (
      <div className="rounded-xl border border-zinc-200 bg-white p-8 shadow-sm dark:border-zinc-800 dark:bg-zinc-900">
        <div className="flex items-center gap-3 text-xs font-semibold text-zinc-500 dark:text-zinc-400">
          <span className="h-4 w-4 animate-spin rounded-full border-2 border-zinc-500 border-t-transparent" />
          <span>상품 평가 데이터를 불러오는 중입니다...</span>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6" data-testid="product-evaluation-tab">
      {/* 1. Evaluation Summary Header */}
      <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-zinc-100 pb-4 dark:border-zinc-800">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-zinc-900 dark:text-white">
                상품 내부 평가 (Product Evaluation)
              </h3>
              <span
                data-testid="evaluation-status-badge"
                className={`inline-flex items-center rounded-full border px-2.5 py-0.5 text-[11px] font-bold ${STATUS_BADGE_CLASSES[savedRecord.status]}`}
              >
                {EVALUATION_STATUS_LABELS[savedRecord.status].ko} ({savedRecord.status})
              </span>
              {isDirty && (
                <span
                  data-testid="evaluation-unsaved-badge"
                  className="inline-flex items-center gap-1 rounded-full border border-amber-300 bg-amber-50 px-2 py-0.5 text-[11px] font-bold text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/40 dark:text-amber-300"
                >
                  <span className="h-1.5 w-1.5 rounded-full bg-amber-500 animate-pulse" />
                  미저장 변경사항
                </span>
              )}
            </div>
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              6개 영역 · 15개 세부 항목(총 100점) 기준으로 K·SELECT 어드민 내부 평가를 기록합니다.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setAllCategoriesExpanded(true)}
              className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 cursor-pointer"
            >
              모두 펼치기
            </button>
            <button
              type="button"
              onClick={() => setAllCategoriesExpanded(false)}
              className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 cursor-pointer"
            >
              모두 접기
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
          {/* Total Score */}
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                Evaluation Total Score
              </span>
              {isScoreFinalized ? (
                <span
                  data-testid="score-finalized-tag"
                  className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700 dark:text-emerald-300"
                >
                  확정 점수
                </span>
              ) : (
                <span
                  data-testid="score-provisional-tag"
                  className="rounded bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:text-amber-300"
                >
                  {liveComputed.completedItemCount === 0 ? "미산정" : "임시 합산 (미확정)"}
                </span>
              )}
            </div>
            <div className="mt-2 flex items-baseline gap-1.5">
              <span
                data-testid="evaluation-total-score"
                className={`text-2xl font-extrabold tabular-nums ${
                  isScoreFinalized
                    ? "text-emerald-600 dark:text-emerald-400"
                    : "text-zinc-900 dark:text-zinc-100"
                }`}
              >
                {liveComputed.formattedTotalScore}
              </span>
              <span className="text-xs font-semibold text-zinc-400 dark:text-zinc-500">
                / 100
              </span>
            </div>
            {!isScoreFinalized && liveComputed.completedItemCount > 0 && (
              <p className="mt-1 text-[11px] text-amber-700 dark:text-amber-400/90">
                평가 완료 저장 전까지는 확정 점수가 아닌 임시 합산 점수입니다.
              </p>
            )}
          </div>

          {/* Completed Items Progress */}
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
            <div className="flex items-center justify-between text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
              <span>평가 완료 항목</span>
              <span className="font-mono text-zinc-700 dark:text-zinc-300">{progressPercent}%</span>
            </div>
            <div className="mt-2 flex items-baseline gap-1">
              <span
                data-testid="evaluation-completed-count"
                className="text-2xl font-extrabold tabular-nums text-zinc-900 dark:text-white"
              >
                {liveComputed.completedItemCount}
              </span>
              <span className="text-xs font-semibold text-zinc-400 dark:text-zinc-500">
                / {EVALUATION_TOTAL_CRITERIA_COUNT} 항목
              </span>
            </div>
            <div className="mt-2 h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  liveComputed.completedItemCount === EVALUATION_TOTAL_CRITERIA_COUNT
                    ? "bg-emerald-500"
                    : "bg-sky-500"
                }`}
                style={{ width: `${progressPercent}%` }}
              />
            </div>
          </div>

          {/* Last Saved (America/New_York) */}
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
            <div className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
              Last Saved (America/New_York)
            </div>
            <div
              data-testid="evaluation-last-saved"
              className="mt-2 text-sm font-bold tabular-nums text-zinc-900 dark:text-zinc-100"
            >
              {savedRecord.lastSavedAt
                ? `${formatEasternDateTime(savedRecord.lastSavedAt)} ET`
                : "미저장"}
            </div>
            <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              {savedRecord.exists ? `버전 v${savedRecord.version}` : "아직 저장된 이력이 없습니다."}
            </div>
          </div>

          {/* Last Modified By (KSN-EVAL-006 Improvement 5: Regulatory Status separated into dedicated section) */}
          <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-950/60">
            <div className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
              Last Modified By
            </div>
            <div
              data-testid="evaluation-last-modified-by"
              className="mt-2 truncate text-sm font-bold text-zinc-900 dark:text-zinc-100"
            >
              {savedRecord.lastModifiedByName || "—"}
            </div>
            <div className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              {savedRecord.lastModifiedByName ? "최종 평가 저장 담당자" : "저장 이력 없음"}
            </div>
          </div>
        </div>
      </div>

      {/* 2. Feedback / Validation / Auth / Conflict / Network Banner */}
      {feedback.kind !== "idle" && (
        <div
          role={feedback.kind === "success" || feedback.kind === "saving" ? "status" : "alert"}
          data-testid={`evaluation-feedback-${feedback.kind}`}
          className={`rounded-xl border p-4 text-xs ${
            feedback.kind === "saving"
              ? "border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800/70 dark:bg-sky-950/30 dark:text-sky-200"
              : feedback.kind === "success"
                ? "border-emerald-300 bg-emerald-50 text-emerald-900 dark:border-emerald-800/70 dark:bg-emerald-950/30 dark:text-emerald-200"
                : feedback.kind === "conflict"
                  ? "border-amber-400 bg-amber-50 text-amber-950 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200"
                  : "border-rose-300 bg-rose-50 text-rose-900 dark:border-rose-800/70 dark:bg-rose-950/30 dark:text-rose-200"
          }`}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 font-bold">
                {feedback.kind === "saving" && (
                  <span className="h-3.5 w-3.5 animate-spin rounded-full border-2 border-current border-t-transparent" />
                )}
                <span>
                  {feedback.kind === "saving"
                    ? "저장 중"
                    : feedback.kind === "success"
                      ? "저장 완료"
                      : feedback.kind === "validation"
                        ? "입력 검증 필요 (저장 차단)"
                        : feedback.kind === "auth"
                          ? "인증 · 권한 오류"
                          : feedback.kind === "conflict"
                            ? "동시 수정 충돌 (CONFLICT)"
                            : "네트워크 / DB 오류"}
                </span>
                {feedback.errorCode && (
                  <span className="rounded bg-black/10 px-1.5 py-0.5 font-mono text-[10px] dark:bg-white/10">
                    {feedback.errorCode}
                  </span>
                )}
              </div>
              <p className="leading-relaxed">{feedback.message}</p>

              {/* Validation issue breakdown */}
              {feedback.kind === "validation" &&
                feedback.issues &&
                feedback.issues.length > 1 && (
                  <ul className="mt-1.5 list-disc space-y-0.5 pl-4 text-[11px]">
                    {feedback.issues.map((issue, idx) => (
                      <li key={`${issue.field}-${idx}`}>{issue.message}</li>
                    ))}
                  </ul>
                )}

              {/* Conflict metadata & unsaved input protection notice */}
              {feedback.kind === "conflict" && (
                <div className="mt-2 space-y-1 text-[11px]">
                  {feedback.conflict && (
                    <p>
                      최신 수정자:{" "}
                      <strong>{feedback.conflict.lastModifiedByName || "다른 관리자"}</strong>
                      {feedback.conflict.lastSavedAt && (
                        <>
                          {" "}
                          · 수정 시각:{" "}
                          <strong>
                            {formatEasternDateTime(feedback.conflict.lastSavedAt)} ET
                          </strong>
                        </>
                      )}{" "}
                      (v{feedback.conflict.currentVersion})
                    </p>
                  )}
                  <p className="opacity-90">
                    현재 화면에 입력하신 내용은 자동으로 덮어쓰지 않고 보존되었습니다. 아래 버튼으로
                    최신 데이터를 불러온 뒤 다시 검토하여 저장해 주세요.
                  </p>
                </div>
              )}
            </div>

            {feedback.kind === "conflict" && (
              <button
                type="button"
                onClick={handleReloadLatest}
                disabled={isReloadingLatest}
                data-testid="evaluation-reload-latest-btn"
                className="shrink-0 rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-amber-500 disabled:opacity-50 cursor-pointer"
              >
                {isReloadingLatest ? "불러오는 중..." : "최신 데이터 불러오기"}
              </button>
            )}
          </div>
        </div>
      )}

      {/* 2. Product Selection Status & Operational Status (Single Source of Truth: products table) */}
      {selectionStatus !== undefined && tradingStatus !== undefined && onUpdateProductStatus && (
        <div
          data-testid="evaluation-product-status-section"
          className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 pb-2.5 dark:border-zinc-800">
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
                제품 선정 상태 · 운영 상태 (Product Status — Basic Info 동기화)
              </h4>
              <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                기본 정보(Basic Info) 및 상품 목록과 동일한 상태를 즉시 반영합니다. 평가 점수·담당자 추천(Recommendation)과는 독립적으로 관리됩니다.
              </p>
            </div>
            {isUpdatingProductStatus && (
              <span className="text-[11px] font-semibold text-sky-600 dark:text-sky-400">
                상태 저장 중...
              </span>
            )}
          </div>

          {productStatusFeedback && (
            <div
              role={productStatusFeedback.kind === "error" ? "alert" : "status"}
              data-testid={`evaluation-product-status-feedback-${productStatusFeedback.kind}`}
              className={`rounded-lg border px-3 py-2 text-[11px] font-semibold ${
                productStatusFeedback.kind === "error"
                  ? "border-rose-300 bg-rose-50 text-rose-800 dark:border-rose-800/70 dark:bg-rose-950/30 dark:text-rose-200"
                  : "border-emerald-300 bg-emerald-50 text-emerald-800 dark:border-emerald-800/70 dark:bg-emerald-950/30 dark:text-emerald-200"
              }`}
            >
              {productStatusFeedback.message}
            </div>
          )}

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1">
              <label
                htmlFor={`eval-selection-status-${productId}`}
                className="block text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
              >
                제품 선정 상태 (Product Selection Status)
              </label>
              <select
                id={`eval-selection-status-${productId}`}
                data-testid="evaluation-selection-status-select"
                value={selectionStatus}
                disabled={isUpdatingProductStatus}
                onChange={(e) => onUpdateProductStatus("selection_status", e.target.value)}
                className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-bold text-zinc-900 outline-none focus:border-zinc-950 disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-950 dark:text-white dark:focus:border-zinc-500"
              >
                <option value="UNREVIEWED">미검토</option>
                <option value="UNDER_REVIEW">검토 중</option>
                <option value="INFO_REQUESTED">정보 요청</option>
                <option value="SELECTED">선정</option>
                <option value="NOT_SELECTED">미선정</option>
              </select>
            </div>

            <div className="space-y-1">
              <label
                htmlFor={`eval-trading-status-${productId}`}
                className="block text-[11px] font-bold text-zinc-700 dark:text-zinc-300"
              >
                운영 상태 (Operational Status)
              </label>
              <select
                id={`eval-trading-status-${productId}`}
                data-testid="evaluation-trading-status-select"
                value={tradingStatus}
                disabled={isUpdatingProductStatus}
                onChange={(e) => onUpdateProductStatus("trading_status", e.target.value)}
                className="w-full rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs font-bold text-zinc-900 outline-none focus:border-zinc-950 disabled:opacity-60 dark:border-zinc-800 dark:bg-zinc-950 dark:text-white dark:focus:border-zinc-500"
              >
                <option value="active">운영 중 (Active)</option>
                <option value="inactive">운영 중지 (Inactive)</option>
                <option value="historical">운영 종료 (Historical)</option>
              </select>
            </div>
          </div>
        </div>
      )}

      {/* 3. Evaluation Regulatory Status & Read-Only KSN-COMPLIANCE-V1 Reference */}
      <div
        data-testid="evaluation-regulatory-section"
        className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 pb-2.5 dark:border-zinc-800">
          <div>
            <h4 className="text-xs font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
              Evaluation 규제 판정 (Evaluation Regulatory Status)
            </h4>
            <p className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">
              평가 참고용 규제 판정(PENDING / PASS / FAIL)이며 공식 KSN-COMPLIANCE-V1 검증 상태를 변경하지 않습니다.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {savedRecord.regulatoryUpdatedAt && (
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                최근 변경: {formatEasternDateTime(savedRecord.regulatoryUpdatedAt)} ET
              </span>
            )}
            {onOpenComplianceTab && (
              <button
                type="button"
                onClick={onOpenComplianceTab}
                className="rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-zinc-700 hover:bg-zinc-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-800 cursor-pointer"
              >
                공식 규제 탭 →
              </button>
            )}
          </div>
        </div>

        {/* Evaluation-Scoped Regulatory Status Controls */}
        <div
          role="radiogroup"
          aria-label="Evaluation 전용 규제 상태"
          className="grid grid-cols-1 gap-2 sm:grid-cols-3"
        >
          {EVALUATION_REGULATORY_STATUSES.map((regStatus) => {
            const meta = EVALUATION_REGULATORY_STATUS_LABELS[regStatus];
            const isSelected = savedRecord.regulatoryStatus === regStatus;
            const style = REG_STATUS_BUTTON_CLASSES[regStatus];

            return (
              <button
                key={regStatus}
                type="button"
                role="radio"
                aria-checked={isSelected}
                disabled={isUpdatingRegulatory}
                onClick={() => handleUpdateRegulatoryStatus(regStatus)}
                data-testid={`regulatory-status-btn-${regStatus}`}
                className={`rounded-lg border px-3.5 py-2.5 text-left transition-all disabled:opacity-60 cursor-pointer ${
                  isSelected ? style.active : style.inactive
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold">{meta.labelKo}</span>
                  <span className="font-mono text-[10px] opacity-80">{regStatus}</span>
                </div>
              </button>
            );
          })}
        </div>

        {/* Compact Governance Disclaimer & Read-Only Compliance Reference */}
        <div
          data-testid="evaluation-governance-disclaimer"
          className="rounded-lg border border-amber-300/60 bg-amber-50/60 px-3 py-2 text-[11px] text-amber-950 dark:border-amber-800/50 dark:bg-amber-950/20 dark:text-amber-200"
        >
          <strong>안내:</strong> Evaluation 점수·규제 판정만으로 상품 선정·운영 상태나 공식 Compliance 검증 상태가 자동 변경되지 않습니다.{" "}
          <strong>법적 판매 가능 여부는 Evaluation 점수만으로 판단할 수 없으며</strong>, 공식 Compliance 검토를 따릅니다.
        </div>

        <div
          data-testid="compliance-reference-readonly"
          className="rounded-lg border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-950/60 space-y-2"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-bold text-zinc-800 dark:text-zinc-200">
                공식 KSN-COMPLIANCE-V1 현황
              </span>
              <span className="rounded bg-zinc-200 px-1.5 py-0.5 text-[10px] font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                읽기 전용 참조 (Read-Only)
              </span>
            </div>
            {complianceRef.updatedAt && (
              <span className="text-[10px] text-zinc-500 dark:text-zinc-400">
                업데이트: {formatEasternDateTime(complianceRef.updatedAt)} ET
              </span>
            )}
          </div>

          {!complianceRef.exists ? (
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              등록된 공식 Compliance 데이터가 없습니다. (주 제조시설 연결 수:{" "}
              <strong className="text-zinc-800 dark:text-zinc-200">
                {complianceRef.primaryFacilityCount}
              </strong>
              )
            </p>
          ) : (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              <div className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">US Classification</div>
                <div className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100">
                  {formatComplianceToken(complianceRef.usClassification)}
                </div>
              </div>
              <div className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Official Verification</div>
                <div className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100">
                  {formatComplianceToken(complianceRef.verificationStatus)}
                </div>
              </div>
              <div className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Import Readiness</div>
                <div className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100">
                  {formatComplianceToken(complianceRef.importReadinessStatus)}
                </div>
              </div>
              <div className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Primary Facility</div>
                <div className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100">
                  {complianceRef.primaryFacilityCount}개 연결
                </div>
              </div>
              <div className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">MoCRA Listing</div>
                <div className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100">
                  {formatComplianceToken(complianceRef.mocraListingStatus)}
                </div>
              </div>
              <div className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">OTC Applicability</div>
                <div className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100">
                  {formatComplianceToken(complianceRef.otcApplicability)}
                </div>
              </div>
              <div className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">OTC Listing</div>
                <div className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100">
                  {formatComplianceToken(complianceRef.otcListingStatus)}
                </div>
              </div>
              <div className="rounded border border-zinc-200/80 bg-white px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">Drug Facts</div>
                <div className="text-[11px] font-bold text-zinc-900 dark:text-zinc-100">
                  {formatComplianceToken(complianceRef.drugFactsStatus)}
                </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* 4. Evaluation Form — 6 Categories Accordion */}
      <div className="space-y-3">
        {EVALUATION_CATEGORIES.map((category) => {
          const criteria = EVALUATION_CRITERIA_BY_CATEGORY[category.id];
          const isExpanded = expandedCategories[category.id];
          const catScore = liveComputed.categoryScores[category.id];
          const catCompletedCount = criteria.filter(
            (c) => draftItems[c.id]?.grade !== null && draftItems[c.id]?.grade !== undefined
          ).length;
          const catHasMissing = criteria.some((c) => missingCriteriaSet.has(c.id));

          return (
            <div
              key={category.id}
              data-testid={`evaluation-category-${category.id}`}
              className={`rounded-xl border bg-white shadow-sm transition-colors dark:bg-zinc-900 ${
                catHasMissing
                  ? "border-rose-400 dark:border-rose-700"
                  : "border-zinc-200 dark:border-zinc-800"
              }`}
            >
              {/* Accordion Header */}
              <button
                type="button"
                onClick={() => toggleCategory(category.id)}
                aria-expanded={isExpanded}
                data-testid={`evaluation-category-toggle-${category.id}`}
                className="flex w-full items-center justify-between gap-4 px-5 py-4 text-left hover:bg-zinc-50/70 dark:hover:bg-zinc-800/40 rounded-xl transition-colors cursor-pointer"
              >
                <div className="min-w-0 flex-1 space-y-0.5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-zinc-900 text-[11px] font-bold text-white dark:bg-zinc-100 dark:text-zinc-950">
                      {category.order}
                    </span>
                    <span className="text-sm font-bold text-zinc-900 dark:text-white">
                      {category.labelKo}
                    </span>
                    <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">
                      ({category.labelEn})
                    </span>
                    {catHasMissing && (
                      <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold text-rose-600 dark:text-rose-300">
                        누락 항목 있음
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                    {category.descriptionKo}
                  </p>
                </div>

                <div className="flex shrink-0 items-center gap-4">
                  <div className="text-right">
                    <div
                      data-testid={`category-score-${category.id}`}
                      className="text-sm font-bold tabular-nums text-zinc-900 dark:text-white"
                    >
                      {formatEvaluationScore(catScore)}{" "}
                      <span className="text-xs font-normal text-zinc-400 dark:text-zinc-500">
                        / {category.maxScore}점
                      </span>
                    </div>
                    <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      {catCompletedCount} / {criteria.length} 완료
                    </div>
                  </div>
                  <svg
                    xmlns="http://www.w3.org/2000/svg"
                    viewBox="0 0 20 20"
                    fill="currentColor"
                    className={`h-4 w-4 text-zinc-400 transition-transform ${
                      isExpanded ? "rotate-180" : ""
                    }`}
                    aria-hidden="true"
                  >
                    <path
                      fillRule="evenodd"
                      d="M5.23 7.21a.75.75 0 011.06.02L10 11.168l3.71-3.938a.75.75 0 111.08 1.04l-4.25 4.5a.75.75 0 01-1.08 0l-4.25-4.5a.75.75 0 01.02-1.06z"
                      clipRule="evenodd"
                    />
                  </svg>
                </div>
              </button>

              {/* Accordion Body — Criteria List */}
              {isExpanded && (
                <div className="divide-y divide-zinc-100 border-t border-zinc-100 dark:divide-zinc-800 dark:border-zinc-800">
                  {criteria.map((criterion) => {
                    const entry = draftItems[criterion.id];
                    const selectedGrade = entry?.grade ?? null;
                    const currentScore =
                      selectedGrade !== null
                        ? calculateCriterionScore(criterion.id, selectedGrade)
                        : null;
                    const isMissing = missingCriteriaSet.has(criterion.id);

                    return (
                      <div
                        key={criterion.id}
                        data-testid={`evaluation-criterion-${criterion.id}`}
                        className={`p-5 space-y-3 transition-colors ${
                          isMissing ? "bg-rose-50/40 dark:bg-rose-950/15" : ""
                        }`}
                      >
                        <div className="flex flex-wrap items-start justify-between gap-4">
                          {/* Criterion Title & Info Icon */}
                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                                {criterion.id}
                              </span>
                              <span className="text-xs font-bold text-zinc-900 dark:text-white">
                                {criterion.labelKo}
                              </span>
                              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                                ({criterion.labelEn})
                              </span>
                              <EvaluationCriterionInfo criterion={criterion} />
                              {isMissing && (
                                <span className="rounded bg-rose-500/15 px-1.5 py-0.5 text-[10px] font-bold text-rose-600 dark:text-rose-300">
                                  필수 선택
                                </span>
                              )}
                            </div>
                          </div>

                          {/* Current Score / Max Score */}
                          <div className="flex shrink-0 items-center gap-2">
                            <span
                              data-testid={`criterion-score-${criterion.id}`}
                              className="font-mono text-xs font-bold tabular-nums text-zinc-900 dark:text-zinc-100"
                            >
                              {currentScore !== null ? formatEvaluationScore(currentScore) : "—"}
                            </span>
                            <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
                              / {formatEvaluationScore(criterion.maxScore)}점
                            </span>
                          </div>
                        </div>

                        {/* Grade Selector Row */}
                        <div className="flex flex-wrap items-center gap-2">
                          <div
                            role="radiogroup"
                            aria-label={`${criterion.labelKo} 등급 선택`}
                            className="inline-flex flex-wrap items-center gap-1.5"
                          >
                            {EVALUATION_GRADES.map((grade) => {
                              const isSelected = selectedGrade === grade;
                              const gradePoints = formatEvaluationScore(
                                calculateCriterionScore(criterion.id, grade)
                              );
                              return (
                                <button
                                  key={grade}
                                  type="button"
                                  role="radio"
                                  aria-checked={isSelected}
                                  onClick={() => handleSelectGrade(criterion.id, grade)}
                                  data-testid={`grade-btn-${criterion.id}-${grade}`}
                                  className={`inline-flex items-center gap-1 rounded-lg border px-3 py-1.5 text-xs font-bold transition-all cursor-pointer ${
                                    isSelected
                                      ? GRADE_SELECTED_CLASSES[grade]
                                      : "border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-500"
                                  }`}
                                >
                                  <span>{grade}</span>
                                  <span
                                    className={`font-mono text-[10px] ${
                                      isSelected
                                        ? "text-white/85"
                                        : "text-zinc-400 dark:text-zinc-500"
                                    }`}
                                  >
                                    ({gradePoints})
                                  </span>
                                </button>
                              );
                            })}
                          </div>

                          {selectedGrade !== null && (
                            <button
                              type="button"
                              onClick={() => handleSelectGrade(criterion.id, null)}
                              className="text-[11px] font-medium text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 px-1.5 py-1 cursor-pointer"
                            >
                              선택 해제
                            </button>
                          )}
                        </div>

                        {/* Optional Criterion Memo */}
                        <div>
                          <input
                            type="text"
                            value={entry?.memo ?? ""}
                            onChange={(e) => handleMemoChange(criterion.id, e.target.value)}
                            placeholder="항목별 참고 메모 (선택 사항 · D/F 등급도 사유 입력 필수 아님)"
                            aria-label={`${criterion.labelKo} 메모`}
                            data-testid={`criterion-memo-${criterion.id}`}
                            className="w-full rounded-lg border border-zinc-200 bg-zinc-50/50 px-3 py-2 text-xs text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:bg-white focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-600"
                          />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* 4. Overall Evaluation Comment & Evaluator Recommendation */}
      <div className="rounded-xl border border-zinc-200 bg-white p-6 shadow-sm dark:border-zinc-800 dark:bg-zinc-900 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-100 pb-3 dark:border-zinc-800">
          <h4 className="text-xs font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            종합 평가 의견 및 담당자 추천
          </h4>
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
            임시 저장 시 선택 · 평가 완료 시 필수
          </span>
        </div>

        {/* Advisory Score Band Guide (Non-binding) */}
        <div className="rounded-lg border border-zinc-200 bg-zinc-50/70 px-3.5 py-2.5 text-xs text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300">
          <span className="font-bold text-zinc-900 dark:text-white">참고 가이드: </span>
          {advisoryGuide.guideTextKo}
        </div>

        {/* Recommendation Selector */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <label className="text-xs font-bold text-zinc-800 dark:text-zinc-200">
              담당자 추천 (Recommendation) <span className="text-rose-500">*</span>
            </label>
            {recommendation && (
              <button
                type="button"
                onClick={() => setRecommendation(null)}
                className="text-[11px] font-medium text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
              >
                선택 해제
              </button>
            )}
          </div>
          <div
            role="radiogroup"
            aria-label="담당자 추천 선택"
            className={`grid grid-cols-1 gap-3 md:grid-cols-3 rounded-lg ${
              hasMissingRecommendationIssue ? "ring-2 ring-rose-500/70 p-1" : ""
            }`}
          >
            {EVALUATION_RECOMMENDATIONS.map((recCode) => {
              const meta = EVALUATION_RECOMMENDATION_META[recCode];
              const isSelected = recommendation === recCode;
              const selectedStyle =
                recCode === "PRIORITY"
                  ? "border-emerald-500 bg-emerald-50/70 dark:border-emerald-500/80 dark:bg-emerald-950/30"
                  : recCode === "CONDITIONAL"
                    ? "border-amber-500 bg-amber-50/70 dark:border-amber-500/80 dark:bg-amber-950/30"
                    : "border-rose-500 bg-rose-50/70 dark:border-rose-500/80 dark:bg-rose-950/30";

              return (
                <button
                  key={recCode}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => setRecommendation(recCode)}
                  data-testid={`recommendation-btn-${recCode}`}
                  className={`rounded-xl border p-3.5 text-left transition-all cursor-pointer ${
                    isSelected
                      ? selectedStyle
                      : "border-zinc-200 bg-white hover:border-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-600"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-bold text-zinc-900 dark:text-white">
                      {meta.labelKo}
                    </span>
                    <span className="font-mono text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">
                      {recCode}
                    </span>
                  </div>
                  <p className="mt-1 text-[11px] leading-relaxed text-zinc-600 dark:text-zinc-400">
                    {meta.descriptionKo}
                  </p>
                </button>
              );
            })}
          </div>
          {hasMissingRecommendationIssue && (
            <p className="text-[11px] font-semibold text-rose-600 dark:text-rose-400">
              평가 완료를 위해 담당자 추천(우선 추천 / 조건부 추천 / 보류)을 선택해 주세요.
            </p>
          )}
        </div>

        {/* Overall Comment Textarea (KSN-EVAL-006 Improvement 2: Optional) */}
        <div className="space-y-1.5">
          <label
            htmlFor={`evaluation-overall-comment-${productId}`}
            className="block text-xs font-bold text-zinc-800 dark:text-zinc-200"
          >
            종합 평가 의견 (Overall Comment){" "}
            <span className="text-[11px] font-normal text-zinc-500 dark:text-zinc-400">(선택)</span>
          </label>
          <textarea
            id={`evaluation-overall-comment-${productId}`}
            rows={4}
            value={overallComment}
            onChange={(e) => setOverallComment(e.target.value)}
            placeholder="미국 뷰티 서플라이 입점 적합성, 가격 경쟁력, 리스크 및 보완 필요 사항 등 종합 의견을 자유롭게 작성해 주세요. (선택 입력)"
            data-testid="evaluation-overall-comment"
            className="w-full rounded-lg border border-zinc-200 px-3.5 py-2.5 text-xs leading-relaxed text-zinc-900 placeholder:text-zinc-400 focus:border-zinc-400 focus:outline-none dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:placeholder:text-zinc-500 dark:focus:border-zinc-600"
          />
        </div>

        {/* Save Draft vs Complete Evaluation Action Bar */}
        <div className="flex flex-wrap items-center justify-between gap-4 border-t border-zinc-100 pt-4 dark:border-zinc-800">
          <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
            {liveComputed.completedItemCount < EVALUATION_TOTAL_CRITERIA_COUNT ? (
              <span>
                미평가 항목{" "}
                <strong className="text-zinc-800 dark:text-zinc-200">
                  {EVALUATION_TOTAL_CRITERIA_COUNT - liveComputed.completedItemCount}개
                </strong>{" "}
                남음 · 임시 저장은 언제든 가능합니다.
              </span>
            ) : (
              <span>15개 항목 평가 완료 · 담당자 추천 선택 후 완료 저장할 수 있습니다. (종합 의견은 선택 사항)</span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={() => handleSave("DRAFT")}
              disabled={isSaving}
              data-testid="evaluation-save-draft-btn"
              className="rounded-lg border border-zinc-300 bg-white px-4 py-2 text-xs font-bold text-zinc-800 hover:bg-zinc-50 disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
            >
              {isSaving && savingMode === "DRAFT" ? "임시 저장 중..." : "임시 저장 (Save Draft)"}
            </button>
            <button
              type="button"
              onClick={() => handleSave("COMPLETE")}
              disabled={isSaving}
              data-testid="evaluation-complete-btn"
              className="rounded-lg bg-emerald-600 px-5 py-2 text-xs font-bold text-white hover:bg-emerald-500 disabled:opacity-50 shadow-sm transition-colors cursor-pointer"
            >
              {isSaving && savingMode === "COMPLETE"
                ? "완료 저장 중..."
                : savedRecord.status === "COMPLETED"
                  ? "완료 평가 다시 저장"
                  : "평가 완료 (Complete Evaluation)"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
});
