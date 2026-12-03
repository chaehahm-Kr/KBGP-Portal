/**
 * KSN-EVALUATION-V1 (KSN-EVAL-002)
 * Shared TypeScript Contract for Agent 1 (Foundation), Agent 2 (Detail UI), and Agent 3 (Listing UI).
 */

export const EVALUATION_TAB_QUERY = "evaluation" as const;
export const EVALUATION_TOTAL_CRITERIA_COUNT = 15 as const;
export const EVALUATION_MAX_TOTAL_SCORE = 100 as const;

export const EVALUATION_GRADES = ["A", "B", "C", "D", "F"] as const;
export type EvaluationGrade = (typeof EVALUATION_GRADES)[number];

export const EVALUATION_GRADE_MULTIPLIERS: Record<EvaluationGrade, number> = {
  A: 1.0,
  B: 0.8,
  C: 0.6,
  D: 0.4,
  F: 0.0,
};

export const EVALUATION_STATUSES = [
  "NOT_EVALUATED",
  "IN_PROGRESS",
  "COMPLETED",
] as const;
export type EvaluationStatus = (typeof EVALUATION_STATUSES)[number];

export const EVALUATION_RECOMMENDATIONS = [
  "PRIORITY",
  "CONDITIONAL",
  "HOLD",
] as const;
export type EvaluationRecommendation = (typeof EVALUATION_RECOMMENDATIONS)[number];

export const EVALUATION_REGULATORY_STATUSES = [
  "PENDING",
  "PASS",
  "FAIL",
] as const;
export type EvaluationRegulatoryStatus = (typeof EVALUATION_REGULATORY_STATUSES)[number];

export const EVALUATION_CATEGORY_IDS = [
  "CUSTOMER_FIT",
  "PRICE_COMPETITIVENESS",
  "PRODUCT_DIFFERENTIATION",
  "SUPPLY_STABILITY",
  "OPERATIONAL_FIT",
  "US_COMPLIANCE_READINESS",
] as const;
export type EvaluationCategoryId = (typeof EVALUATION_CATEGORY_IDS)[number];

export const EVALUATION_CRITERION_IDS = [
  "CF-01",
  "CF-02",
  "CF-03",
  "PC-01",
  "PC-02",
  "PC-03",
  "PD-01",
  "PD-02",
  "SS-01",
  "SS-02",
  "OF-01",
  "OF-02",
  "UC-01",
  "UC-02",
  "UC-03",
] as const;
export type EvaluationCriterionId = (typeof EVALUATION_CRITERION_IDS)[number];

export type EvaluationSaveMode = "DRAFT" | "COMPLETE";

export type EvaluationErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "PRODUCT_NOT_FOUND"
  | "VALIDATION_ERROR"
  | "INCOMPLETE_CRITERIA"
  | "MISSING_OVERALL_COMMENT"
  | "MISSING_RECOMMENDATION"
  | "INVALID_REGULATORY_STATUS"
  | "CONFLICT"
  | "DATABASE_ERROR";

export interface EvaluationCategoryMeta {
  id: EvaluationCategoryId;
  order: number;
  labelKo: string;
  labelEn: string;
  maxScore: number;
  descriptionKo: string;
}

export interface EvaluationCriterionDefinition {
  id: EvaluationCriterionId;
  categoryId: EvaluationCategoryId;
  order: number;
  labelKo: string;
  labelEn: string;
  maxScore: number;
  purposeKo: string;
  purposeEn: string;
  gradeGuidance: Record<EvaluationGrade, string>;
  suggestedEvidence: string[];
}

export interface EvaluationItemInput {
  grade: EvaluationGrade | null;
  memo?: string | null;
}

export interface StoredEvaluationItemScore {
  grade: EvaluationGrade;
  memo: string | null;
  score: number;
}

export type EvaluationItemsMap = Partial<
  Record<EvaluationCriterionId, StoredEvaluationItemScore>
>;

export type EvaluationCategoryScoresMap = Record<EvaluationCategoryId, number>;

/**
 * Read-only reference snapshot from KSN-COMPLIANCE-V1 (`product_regulatory_compliance`).
 * Displayed as reference only in Evaluation UI; never mutated by Evaluation actions.
 */
export interface EvaluationComplianceReference {
  exists: boolean;
  usClassification: string | null;
  otcApplicability: string | null;
  mocraListingStatus: string | null;
  otcListingStatus: string | null;
  drugFactsStatus: string | null;
  verificationStatus: string | null;
  importReadinessStatus: string | null;
  primaryFacilityCount: number;
  updatedAt: string | null;
}

export interface ProductEvaluationRecord {
  productId: string;
  exists: boolean;
  status: EvaluationStatus;
  itemScores: EvaluationItemsMap;
  categoryScores: EvaluationCategoryScoresMap;
  /**
   * Server-calculated current score (0..100).
   * NOTE: For UI clarity, only treat as a finalized score when status === "COMPLETED".
   */
  totalScore: number | null;
  /**
   * Formatted display score (e.g., "88", "87.5", "—").
   * Null/dash when no criteria are scored yet.
   */
  formattedTotalScore: string;
  completedItemCount: number;
  totalCriteriaCount: typeof EVALUATION_TOTAL_CRITERIA_COUNT;
  overallComment: string | null;
  recommendation: EvaluationRecommendation | null;
  regulatoryStatus: EvaluationRegulatoryStatus;
  regulatoryUpdatedBy: string | null;
  regulatoryUpdatedAt: string | null;
  version: number;
  lastModifiedBy: string | null;
  lastModifiedByName: string | null;
  lastSavedAt: string | null;
  completedAt: string | null;
  createdAt: string | null;
  updatedAt: string | null;
}

/**
 * Listing summary shape for Agent 3 (`app/admin/products/page.tsx` & `admin-products-list.tsx`).
 * Strict Data Policy: `completedScore` and `displayScore` NEVER expose an incomplete score as a final score.
 */
export interface ProductListingEvaluationSummary {
  productId: string;
  status: EvaluationStatus;
  /** Numeric score ONLY when status === "COMPLETED"; otherwise null (used for sorting completed scores). */
  completedScore: number | null;
  /** Formatted numeric string without "/100" when COMPLETED (e.g. "87.5", "88"); otherwise null. */
  displayScore: string | null;
  completedItemCount: number;
  regulatoryStatus: EvaluationRegulatoryStatus;
  recommendation: EvaluationRecommendation | null;
  lastSavedAt: string | null;
  lastModifiedByName: string | null;
  deepLinkHref: string;
}

export interface SaveProductEvaluationInput {
  productId: string;
  mode: EvaluationSaveMode;
  /**
   * Optimistic lock version from the loaded evaluation.
   * Pass `0` or `null` when saving a brand-new evaluation (exists === false).
   */
  expectedVersion: number | null;
  items: Partial<Record<EvaluationCriterionId, EvaluationItemInput>>;
  overallComment?: string | null;
  recommendation?: EvaluationRecommendation | null;
  regulatoryStatus?: EvaluationRegulatoryStatus;
}

export interface UpdateEvaluationRegulatoryStatusInput {
  productId: string;
  regulatoryStatus: EvaluationRegulatoryStatus;
  expectedVersion: number | null;
}

export interface EvaluationConflictMetadata {
  currentVersion: number;
  lastModifiedByName: string | null;
  lastSavedAt: string | null;
}

export interface EvaluationValidationIssue {
  field: string;
  code: EvaluationErrorCode;
  message: string;
}

export type EvaluationActionResult<T> =
  | { ok: true; data: T }
  | {
      ok: false;
      errorCode: EvaluationErrorCode;
      error: string;
      missingCriteriaIds?: EvaluationCriterionId[];
      issues?: EvaluationValidationIssue[];
      conflict?: EvaluationConflictMetadata;
    };

export interface GetProductEvaluationResponse {
  evaluation: ProductEvaluationRecord;
  complianceReference: EvaluationComplianceReference;
}
