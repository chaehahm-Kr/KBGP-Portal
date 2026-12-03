import {
  EVALUATION_CATEGORIES,
  EVALUATION_CRITERIA,
  EVALUATION_CRITERION_BY_ID,
} from "./rubric";
import {
  EVALUATION_GRADES,
  EVALUATION_GRADE_MULTIPLIERS,
  EVALUATION_RECOMMENDATIONS,
  EVALUATION_REGULATORY_STATUSES,
  EVALUATION_TAB_QUERY,
  EVALUATION_TOTAL_CRITERIA_COUNT,
  type EvaluationCategoryScoresMap,
  type EvaluationCriterionId,
  type EvaluationGrade,
  type EvaluationItemInput,
  type EvaluationItemsMap,
  type EvaluationRecommendation,
  type EvaluationRegulatoryStatus,
  type EvaluationSaveMode,
  type EvaluationStatus,
  type EvaluationValidationIssue,
  type ProductEvaluationRecord,
  type ProductListingEvaluationSummary,
  type SaveProductEvaluationInput,
} from "./types";

const VALID_GRADES_SET = new Set<string>(EVALUATION_GRADES);
const VALID_RECOMMENDATIONS_SET = new Set<string>(EVALUATION_RECOMMENDATIONS);
const VALID_REGULATORY_SET = new Set<string>(EVALUATION_REGULATORY_STATUSES);

/**
 * Rounds to 2 decimal places internally to eliminate IEEE-754 float noise (e.g., 2 * 0.8 = 1.6000000000000001).
 */
export function roundInternalScore(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Formats an evaluation score for UI display:
 * - Maximum 1 decimal place
 * - Omits unnecessary ".0" for integers (e.g. 88 -> "88", 87.5 -> "87.5", 1.6 -> "1.6")
 * - Returns "—" when null/undefined/NaN
 */
export function formatEvaluationScore(score: number | null | undefined): string {
  if (score === null || score === undefined || Number.isNaN(score)) {
    return "—";
  }
  const rounded1 = Math.round((score + Number.EPSILON) * 10) / 10;
  return Number.isInteger(rounded1) ? String(rounded1) : rounded1.toFixed(1);
}

export function isValidEvaluationGrade(val: unknown): val is EvaluationGrade {
  return typeof val === "string" && VALID_GRADES_SET.has(val);
}

export function isValidEvaluationRecommendation(val: unknown): val is EvaluationRecommendation {
  return typeof val === "string" && VALID_RECOMMENDATIONS_SET.has(val);
}

export function isValidEvaluationRegulatoryStatus(val: unknown): val is EvaluationRegulatoryStatus {
  return typeof val === "string" && VALID_REGULATORY_SET.has(val);
}

export function calculateCriterionScore(
  criterionId: EvaluationCriterionId,
  grade: EvaluationGrade
): number {
  const def = EVALUATION_CRITERION_BY_ID[criterionId];
  const multiplier = EVALUATION_GRADE_MULTIPLIERS[grade];
  return roundInternalScore(def.maxScore * multiplier);
}

export interface ComputedEvaluationScores {
  normalizedItems: EvaluationItemsMap;
  categoryScores: EvaluationCategoryScoresMap;
  totalScore: number | null;
  formattedTotalScore: string;
  completedItemCount: number;
  missingCriteriaIds: EvaluationCriterionId[];
}

/**
 * Server-authoritative score calculation from raw item inputs.
 * Client-supplied calculated totals are never trusted.
 */
export function computeEvaluationScores(
  rawItems: Partial<Record<EvaluationCriterionId, EvaluationItemInput>> | null | undefined
): ComputedEvaluationScores {
  const normalizedItems: EvaluationItemsMap = {};
  const categoryScores: EvaluationCategoryScoresMap = {
    CUSTOMER_FIT: 0,
    PRICE_COMPETITIVENESS: 0,
    PRODUCT_DIFFERENTIATION: 0,
    SUPPLY_STABILITY: 0,
    OPERATIONAL_FIT: 0,
    US_COMPLIANCE_READINESS: 0,
  };

  let completedItemCount = 0;
  let runningTotal = 0;
  const missingCriteriaIds: EvaluationCriterionId[] = [];

  for (const criterion of EVALUATION_CRITERIA) {
    const entry = rawItems?.[criterion.id];
    const memoTrimmed =
      typeof entry?.memo === "string" && entry.memo.trim().length > 0
        ? entry.memo.trim()
        : null;

    if (entry && isValidEvaluationGrade(entry.grade)) {
      const score = calculateCriterionScore(criterion.id, entry.grade);
      normalizedItems[criterion.id] = {
        grade: entry.grade,
        memo: memoTrimmed,
        score,
      };
      categoryScores[criterion.categoryId] = roundInternalScore(
        categoryScores[criterion.categoryId] + score
      );
      runningTotal = roundInternalScore(runningTotal + score);
      completedItemCount += 1;
    } else {
      missingCriteriaIds.push(criterion.id);
    }
  }

  const totalScore = completedItemCount > 0 ? runningTotal : null;

  return {
    normalizedItems,
    categoryScores,
    totalScore,
    formattedTotalScore: formatEvaluationScore(totalScore),
    completedItemCount,
    missingCriteriaIds,
  };
}

export interface ValidatedEvaluationSavePayload {
  ok: true;
  status: EvaluationStatus;
  computed: ComputedEvaluationScores;
  overallComment: string | null;
  recommendation: EvaluationRecommendation | null;
  regulatoryStatus: EvaluationRegulatoryStatus | undefined;
}

export interface InvalidEvaluationSavePayload {
  ok: false;
  errorCode:
    | "VALIDATION_ERROR"
    | "INCOMPLETE_CRITERIA"
    | "MISSING_OVERALL_COMMENT"
    | "MISSING_RECOMMENDATION"
    | "INVALID_REGULATORY_STATUS";
  error: string;
  missingCriteriaIds?: EvaluationCriterionId[];
  issues: EvaluationValidationIssue[];
}

/**
 * Validates DRAFT vs COMPLETE save payloads on the server.
 * - DRAFT: allows partial or empty criteria; all memos optional (including D/F).
 * - COMPLETE: requires all 15 criteria graded A-F, non-empty overallComment, and valid recommendation.
 *   Item memos (including D/F) are NEVER required for completion.
 */
export function validateEvaluationSaveInput(
  input: SaveProductEvaluationInput
): ValidatedEvaluationSavePayload | InvalidEvaluationSavePayload {
  const issues: EvaluationValidationIssue[] = [];
  const mode: EvaluationSaveMode = input.mode;

  if (!input.productId || typeof input.productId !== "string" || !input.productId.trim()) {
    issues.push({
      field: "productId",
      code: "VALIDATION_ERROR",
      message: "유효한 상품 ID가 필요합니다.",
    });
    return {
      ok: false,
      errorCode: "VALIDATION_ERROR",
      error: "유효한 상품 ID가 필요합니다.",
      issues,
    };
  }

  if (mode !== "DRAFT" && mode !== "COMPLETE") {
    issues.push({
      field: "mode",
      code: "VALIDATION_ERROR",
      message: "저장 모드는 DRAFT 또는 COMPLETE여야 합니다.",
    });
    return {
      ok: false,
      errorCode: "VALIDATION_ERROR",
      error: "저장 모드는 DRAFT 또는 COMPLETE여야 합니다.",
      issues,
    };
  }

  // Validate unknown or malformed grade entries if provided
  if (input.items && typeof input.items === "object") {
    const allowedIds = new Set<string>(EVALUATION_CRITERIA.map((c) => c.id));
    for (const [key, val] of Object.entries(input.items)) {
      if (!allowedIds.has(key)) {
        issues.push({
          field: `items.${key}`,
          code: "VALIDATION_ERROR",
          message: `허용되지 않은 평가 항목 ID입니다: ${key}`,
        });
      } else if (val && val.grade !== null && val.grade !== undefined && !isValidEvaluationGrade(val.grade)) {
        issues.push({
          field: `items.${key}.grade`,
          code: "VALIDATION_ERROR",
          message: `${key} 항목의 등급은 A, B, C, D, F 중 하나여야 합니다.`,
        });
      }
    }
  }

  if (issues.length > 0) {
    return {
      ok: false,
      errorCode: "VALIDATION_ERROR",
      error: issues[0].message,
      issues,
    };
  }

  if (
    input.regulatoryStatus !== undefined &&
    !isValidEvaluationRegulatoryStatus(input.regulatoryStatus)
  ) {
    issues.push({
      field: "regulatoryStatus",
      code: "INVALID_REGULATORY_STATUS",
      message: "규제 판정은 PENDING, PASS, FAIL 중 하나여야 합니다.",
    });
    return {
      ok: false,
      errorCode: "INVALID_REGULATORY_STATUS",
      error: "규제 판정은 PENDING, PASS, FAIL 중 하나여야 합니다.",
      issues,
    };
  }

  const recommendation =
    input.recommendation === null || input.recommendation === undefined || (input.recommendation as string) === ""
      ? null
      : input.recommendation;

  if (recommendation !== null && !isValidEvaluationRecommendation(recommendation)) {
    issues.push({
      field: "recommendation",
      code: "VALIDATION_ERROR",
      message: "담당자 추천은 PRIORITY, CONDITIONAL, HOLD 중 하나여야 합니다.",
    });
    return {
      ok: false,
      errorCode: "VALIDATION_ERROR",
      error: "담당자 추천은 PRIORITY, CONDITIONAL, HOLD 중 하나여야 합니다.",
      issues,
    };
  }

  const overallComment =
    typeof input.overallComment === "string" && input.overallComment.trim().length > 0
      ? input.overallComment.trim()
      : null;

  const computed = computeEvaluationScores(input.items);

  if (mode === "COMPLETE") {
    if (computed.completedItemCount < EVALUATION_TOTAL_CRITERIA_COUNT) {
      issues.push({
        field: "items",
        code: "INCOMPLETE_CRITERIA",
        message: `15개 평가 항목을 모두 선택해야 완료 저장할 수 있습니다. (누락: ${computed.missingCriteriaIds.join(", ")})`,
      });
    }
    if (!overallComment) {
      issues.push({
        field: "overallComment",
        code: "MISSING_OVERALL_COMMENT",
        message: "평가 완료를 위해 종합 평가 의견을 입력해 주세요.",
      });
    }
    if (!recommendation) {
      issues.push({
        field: "recommendation",
        code: "MISSING_RECOMMENDATION",
        message: "평가 완료를 위해 담당자 추천(우선 추천/조건부 추천/보류)을 선택해 주세요.",
      });
    }

    if (issues.length > 0) {
      return {
        ok: false,
        errorCode: issues[0].code as
          | "INCOMPLETE_CRITERIA"
          | "MISSING_OVERALL_COMMENT"
          | "MISSING_RECOMMENDATION",
        error: issues[0].message,
        missingCriteriaIds:
          computed.missingCriteriaIds.length > 0 ? computed.missingCriteriaIds : undefined,
        issues,
      };
    }

    return {
      ok: true,
      status: "COMPLETED",
      computed,
      overallComment,
      recommendation,
      regulatoryStatus: input.regulatoryStatus,
    };
  }

  // DRAFT mode: IN_PROGRESS if any criterion graded or comment/recommendation provided, else NOT_EVALUATED
  const hasAnyDraftContent =
    computed.completedItemCount > 0 ||
    overallComment !== null ||
    recommendation !== null ||
    (input.regulatoryStatus !== undefined && input.regulatoryStatus !== "PENDING");

  return {
    ok: true,
    status: hasAnyDraftContent ? "IN_PROGRESS" : "NOT_EVALUATED",
    computed,
    overallComment,
    recommendation,
    regulatoryStatus: input.regulatoryStatus,
  };
}

export function buildEmptyProductEvaluation(productId: string): ProductEvaluationRecord {
  const emptyCategories: EvaluationCategoryScoresMap = {
    CUSTOMER_FIT: 0,
    PRICE_COMPETITIVENESS: 0,
    PRODUCT_DIFFERENTIATION: 0,
    SUPPLY_STABILITY: 0,
    OPERATIONAL_FIT: 0,
    US_COMPLIANCE_READINESS: 0,
  };

  return {
    productId,
    exists: false,
    status: "NOT_EVALUATED",
    itemScores: {},
    categoryScores: emptyCategories,
    totalScore: null,
    formattedTotalScore: "—",
    completedItemCount: 0,
    totalCriteriaCount: EVALUATION_TOTAL_CRITERIA_COUNT,
    overallComment: null,
    recommendation: null,
    regulatoryStatus: "PENDING",
    regulatoryUpdatedBy: null,
    regulatoryUpdatedAt: null,
    version: 0,
    lastModifiedBy: null,
    lastModifiedByName: null,
    lastSavedAt: null,
    completedAt: null,
    createdAt: null,
    updatedAt: null,
  };
}

export function buildEvaluationDeepLink(productId: string): string {
  return `/admin/products/${productId}?tab=${EVALUATION_TAB_QUERY}`;
}

/**
 * Maps a DB row (or null when not evaluated) to the Listing summary contract.
 * Guarantees incomplete scores are NEVER exposed as final scores in the Products Listing.
 */
export function toProductListingEvaluationSummary(
  productId: string,
  row: {
    status?: string | null;
    total_score?: number | string | null;
    completed_item_count?: number | null;
    regulatory_status?: string | null;
    recommendation?: string | null;
    last_saved_at?: string | null;
    last_modified_by_name?: string | null;
  } | null
): ProductListingEvaluationSummary {
  const deepLinkHref = buildEvaluationDeepLink(productId);
  if (!row) {
    return {
      productId,
      status: "NOT_EVALUATED",
      completedScore: null,
      displayScore: null,
      completedItemCount: 0,
      regulatoryStatus: "PENDING",
      recommendation: null,
      lastSavedAt: null,
      lastModifiedByName: null,
      deepLinkHref,
    };
  }

  const status: EvaluationStatus =
    row.status === "COMPLETED" || row.status === "IN_PROGRESS" ? row.status : "NOT_EVALUATED";

  const numericTotal =
    row.total_score !== null && row.total_score !== undefined
      ? Number(row.total_score)
      : null;

  // STRICT POLICY: Expose score in Listing ONLY when COMPLETED
  const completedScore =
    status === "COMPLETED" && numericTotal !== null && !Number.isNaN(numericTotal)
      ? roundInternalScore(numericTotal)
      : null;

  return {
    productId,
    status,
    completedScore,
    displayScore: completedScore !== null ? formatEvaluationScore(completedScore) : null,
    completedItemCount: Number(row.completed_item_count ?? 0),
    regulatoryStatus: isValidEvaluationRegulatoryStatus(row.regulatory_status)
      ? row.regulatory_status
      : "PENDING",
    recommendation: isValidEvaluationRecommendation(row.recommendation)
      ? row.recommendation
      : null,
    lastSavedAt: row.last_saved_at ?? null,
    lastModifiedByName: row.last_modified_by_name ?? null,
    deepLinkHref,
  };
}

/**
 * Sanity check helper verifying rubric integrity (6 categories, 15 criteria, 100 pts).
 */
export function getRubricTotals() {
  const categorySum = EVALUATION_CATEGORIES.reduce((s, c) => s + c.maxScore, 0);
  const criteriaSum = EVALUATION_CRITERIA.reduce((s, c) => s + c.maxScore, 0);
  return {
    categoryCount: EVALUATION_CATEGORIES.length,
    criteriaCount: EVALUATION_CRITERIA.length,
    categorySum,
    criteriaSum,
  };
}
