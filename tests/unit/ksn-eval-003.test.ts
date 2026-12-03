import React from "react";
import { describe, it, expect, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import * as fs from "fs";
import * as path from "path";

// Mock Foundation server actions for pure UI / SSR rendering tests
vi.mock("@/lib/evaluation/actions", () => ({
  adminGetProductEvaluation: vi.fn(),
  adminSaveProductEvaluation: vi.fn(),
  adminUpdateEvaluationRegulatoryStatus: vi.fn(),
}));

import {
  EVALUATION_CATEGORIES,
  EVALUATION_CRITERIA,
  EVALUATION_CRITERION_BY_ID,
} from "@/lib/evaluation/rubric";
import {
  buildEmptyProductEvaluation,
  computeEvaluationScores,
  formatEvaluationScore,
  validateEvaluationSaveInput,
} from "@/lib/evaluation/scoring";
import {
  EVALUATION_TAB_QUERY,
  type EvaluationCriterionId,
  type EvaluationItemInput,
  type GetProductEvaluationResponse,
  type ProductEvaluationRecord,
} from "@/lib/evaluation/types";
import {
  ProductEvaluationTab,
  buildDraftItemsFromRecord,
  classifyEvaluationErrorCode,
  computeEvaluationDirtyState,
} from "@/components/admin/products/product-evaluation-tab";
import { EvaluationCriterionInfo } from "@/components/admin/products/evaluation-criterion-info";

function buildAllCriteriaInputs(
  grade: "A" | "B" | "C" | "D" | "F" = "B",
  memo: string | null = ""
): Record<EvaluationCriterionId, EvaluationItemInput> {
  const map = {} as Record<EvaluationCriterionId, EvaluationItemInput>;
  for (const c of EVALUATION_CRITERIA) {
    map[c.id] = { grade, memo };
  }
  return map;
}

const SAMPLE_COMPLIANCE_REF = {
  exists: true,
  usClassification: "COSMETIC",
  otcApplicability: "NOT_APPLICABLE",
  mocraListingStatus: "LISTED",
  otcListingStatus: "NOT_APPLICABLE",
  drugFactsStatus: "NOT_APPLICABLE",
  verificationStatus: "VERIFIED",
  importReadinessStatus: "READY",
  primaryFacilityCount: 1,
  updatedAt: "2026-12-01T15:30:00.000Z",
};

describe("KSN-EVAL-003: Product Detail Evaluation Tab & Assessment UI", () => {
  describe("1. Tab Placement & Deep Link Wiring", () => {
    it("places Evaluation tab strictly between Curation and History and supports ?tab=evaluation", () => {
      const tabsSource = fs.readFileSync(
        path.resolve(__dirname, "../../components/admin/product-override-tabs.tsx"),
        "utf-8"
      );

      expect(EVALUATION_TAB_QUERY).toBe("evaluation");
      expect(tabsSource).toContain("EVALUATION_TAB_QUERY");
      expect(tabsSource).toContain('data-testid="product-detail-tab-evaluation"');

      const curationIdx = tabsSource.indexOf('setActiveTab("curation")');
      const evaluationIdx = tabsSource.indexOf('setActiveTab("evaluation")');
      const historyIdx = tabsSource.indexOf('setActiveTab("history")');

      expect(curationIdx).toBeGreaterThan(-1);
      expect(evaluationIdx).toBeGreaterThan(curationIdx);
      expect(historyIdx).toBeGreaterThan(evaluationIdx);
    });

    it("fetches initial evaluation data in app/admin/products/[id]/page.tsx via adminGetProductEvaluation", () => {
      const pageSource = fs.readFileSync(
        path.resolve(__dirname, "../../app/admin/products/[id]/page.tsx"),
        "utf-8"
      );
      expect(pageSource).toContain("adminGetProductEvaluation");
      expect(pageSource).toContain("initialEvaluationData");
      expect(pageSource).toContain("initialEvaluationError");
    });
  });

  describe("2. Summary Header, Provisional vs Finalized Score, & ET Timestamps", () => {
    it("renders NOT_EVALUATED empty state with provisional tag and unstored timestamp", () => {
      const data: GetProductEvaluationResponse = {
        evaluation: buildEmptyProductEvaluation("prod-001"),
        complianceReference: { ...SAMPLE_COMPLIANCE_REF, exists: false },
      };

      const html = renderToStaticMarkup(
        React.createElement(ProductEvaluationTab, {
          productId: "prod-001",
          initialData: data,
        })
      );

      expect(html).toContain("NOT_EVALUATED");
      expect(html).toContain("미평가");
      expect(html).toContain('data-testid="score-provisional-tag"');
      expect(html).toContain("미산정");
      expect(html).toContain("미저장");
      expect(html).toContain("등록된 공식 Compliance 데이터가 없습니다");
    });

    it("renders IN_PROGRESS draft with provisional score clearly distinguished from finalized score", () => {
      const items = {
        "CF-01": { grade: "A" as const, memo: "높은 수요" },
        "PC-02": { grade: "B" as const, memo: "" },
      };
      const computed = computeEvaluationScores(items);
      const record: ProductEvaluationRecord = {
        ...buildEmptyProductEvaluation("prod-002"),
        exists: true,
        status: "IN_PROGRESS",
        itemScores: computed.normalizedItems,
        categoryScores: computed.categoryScores,
        totalScore: computed.totalScore,
        formattedTotalScore: computed.formattedTotalScore,
        completedItemCount: computed.completedItemCount,
        version: 2,
        lastModifiedBy: "staff-1",
        lastModifiedByName: "Jane Admin",
        lastSavedAt: "2026-12-02T19:45:00.000Z", // 2026-12-02 14:45 ET (EST)
      };

      const html = renderToStaticMarkup(
        React.createElement(ProductEvaluationTab, {
          productId: "prod-002",
          initialData: { evaluation: record, complianceReference: SAMPLE_COMPLIANCE_REF },
        })
      );

      expect(html).toContain("IN_PROGRESS");
      expect(html).toContain('data-testid="score-provisional-tag"');
      expect(html).toContain("임시 합산 (미확정)");
      expect(html).toContain("27"); // 15 + 12 = 27 (no ".0")
      expect(html).not.toContain("27.0");
      expect(html).toContain("2026-12-02 14:45 ET");
      expect(html).toContain("Jane Admin");
    });

    it("renders COMPLETED evaluation with finalized score badge and update button label", () => {
      const items = buildAllCriteriaInputs("B", "");
      const computed = computeEvaluationScores(items); // 80
      const record: ProductEvaluationRecord = {
        ...buildEmptyProductEvaluation("prod-003"),
        exists: true,
        status: "COMPLETED",
        itemScores: computed.normalizedItems,
        categoryScores: computed.categoryScores,
        totalScore: computed.totalScore,
        formattedTotalScore: computed.formattedTotalScore,
        completedItemCount: 15,
        overallComment: "입점 추천",
        recommendation: "PRIORITY",
        regulatoryStatus: "PASS",
        version: 4,
        lastModifiedBy: "staff-2",
        lastModifiedByName: "Alex Merchandiser",
        lastSavedAt: "2026-12-02T21:10:00.000Z", // 2026-12-02 16:10 ET
        completedAt: "2026-12-02T21:10:00.000Z",
      };

      const html = renderToStaticMarkup(
        React.createElement(ProductEvaluationTab, {
          productId: "prod-003",
          initialData: { evaluation: record, complianceReference: SAMPLE_COMPLIANCE_REF },
        })
      );

      expect(html).toContain("COMPLETED");
      expect(html).toContain('data-testid="score-finalized-tag"');
      expect(html).toContain("확정 점수");
      expect(html).toContain("80");
      expect(html).not.toContain("80.0");
      expect(html).toContain("완료 평가 다시 저장");
      expect(html).toContain("2026-12-02 16:10 ET");
      expect(html).toContain("Alex Merchandiser");
    });
  });

  describe("3. Rubric Centralization & Criterion Info Accessibility", () => {
    it("renders all 6 categories from EVALUATION_CATEGORIES and Info button with aria attributes", () => {
      const data: GetProductEvaluationResponse = {
        evaluation: buildEmptyProductEvaluation("prod-004"),
        complianceReference: SAMPLE_COMPLIANCE_REF,
      };
      const html = renderToStaticMarkup(
        React.createElement(ProductEvaluationTab, {
          productId: "prod-004",
          initialData: data,
        })
      );

      for (const cat of EVALUATION_CATEGORIES) {
        expect(html).toContain(`data-testid="evaluation-category-${cat.id}"`);
        expect(html).toContain(cat.labelKo);
      }

      // First category is expanded by default, exposing CF-01..CF-03 Info buttons
      expect(html).toContain('data-testid="criterion-info-btn-CF-01"');
      expect(html).toContain('aria-haspopup="dialog"');
      expect(html).toContain('aria-expanded="false"');
    });

    it("EvaluationCriterionInfo consumes central rubric definition without hardcoded criteria text", () => {
      const infoSource = fs.readFileSync(
        path.resolve(__dirname, "../../components/admin/products/evaluation-criterion-info.tsx"),
        "utf-8"
      );
      expect(infoSource).toContain("criterion.purposeKo");
      expect(infoSource).toContain("criterion.gradeGuidance[grade]");
      expect(infoSource).toContain("criterion.suggestedEvidence");
      // Must NOT hardcode individual criterion rubric text
      expect(infoSource).not.toContain("뷰티 서플라이 핵심 타깃의 대표 고민");

      const html = renderToStaticMarkup(
        React.createElement(EvaluationCriterionInfo, {
          criterion: EVALUATION_CRITERION_BY_ID["CF-01"],
        })
      );
      expect(html).toContain('aria-label="뷰티 서플라이 고객 수요 평가 기준 안내"');
    });
  });

  describe("4. Validation Rules, Optional D/F Memos, & Re-Edit Dirty Tracking", () => {
    it("allows saving D and F grades without any memo in both DRAFT and COMPLETE modes", () => {
      const dfItems = buildAllCriteriaInputs("D", "");
      dfItems["CF-01"] = { grade: "F", memo: "" };
      dfItems["UC-01"] = { grade: "F", memo: null };

      const draftCheck = validateEvaluationSaveInput({
        productId: "prod-df",
        mode: "DRAFT",
        expectedVersion: 0,
        items: dfItems,
      });
      expect(draftCheck.ok).toBe(true);

      const completeCheck = validateEvaluationSaveInput({
        productId: "prod-df",
        mode: "COMPLETE",
        expectedVersion: 0,
        items: dfItems,
        overallComment: "보완 필요",
        recommendation: "HOLD",
      });
      expect(completeCheck.ok).toBe(true);
      if (completeCheck.ok) {
        expect(completeCheck.status).toBe("COMPLETED");
      }
    });

    it("blocks COMPLETE when criteria, overallComment, or recommendation are missing", () => {
      const partial = validateEvaluationSaveInput({
        productId: "prod-missing",
        mode: "COMPLETE",
        expectedVersion: 1,
        items: { "CF-01": { grade: "A", memo: "" } },
        overallComment: "",
        recommendation: null,
      });
      expect(partial.ok).toBe(false);
      if (!partial.ok) {
        expect(partial.errorCode).toBe("INCOMPLETE_CRITERIA");
        expect(partial.missingCriteriaIds?.length).toBe(14);
        expect(partial.issues.some((i) => i.code === "MISSING_OVERALL_COMMENT")).toBe(true);
        expect(partial.issues.some((i) => i.code === "MISSING_RECOMMENDATION")).toBe(true);
      }

      const noComment = validateEvaluationSaveInput({
        productId: "prod-missing",
        mode: "COMPLETE",
        expectedVersion: 1,
        items: buildAllCriteriaInputs("B", ""),
        overallComment: "   ",
        recommendation: "CONDITIONAL",
      });
      expect(noComment.ok).toBe(false);
      if (!noComment.ok) {
        expect(noComment.errorCode).toBe("MISSING_OVERALL_COMMENT");
      }

      const noRec = validateEvaluationSaveInput({
        productId: "prod-missing",
        mode: "COMPLETE",
        expectedVersion: 1,
        items: buildAllCriteriaInputs("B", ""),
        overallComment: "의견 있음",
        recommendation: null,
      });
      expect(noRec.ok).toBe(false);
      if (!noRec.ok) {
        expect(noRec.errorCode).toBe("MISSING_RECOMMENDATION");
      }
    });

    it("tracks dirty state accurately when re-editing a completed evaluation", () => {
      const items = buildAllCriteriaInputs("A", "메모");
      const computed = computeEvaluationScores(items);
      const saved: ProductEvaluationRecord = {
        ...buildEmptyProductEvaluation("prod-reedit"),
        exists: true,
        status: "COMPLETED",
        itemScores: computed.normalizedItems,
        categoryScores: computed.categoryScores,
        totalScore: computed.totalScore,
        formattedTotalScore: computed.formattedTotalScore,
        completedItemCount: 15,
        overallComment: "초기 완료 의견",
        recommendation: "PRIORITY",
        version: 3,
      };

      const initialDraft = buildDraftItemsFromRecord(saved);
      expect(
        computeEvaluationDirtyState(saved, initialDraft, "초기 완료 의견", "PRIORITY")
      ).toBe(false);

      // Re-editing grade marks dirty
      const modifiedItems = { ...initialDraft, "CF-01": { grade: "B" as const, memo: "메모" } };
      expect(
        computeEvaluationDirtyState(saved, modifiedItems, "초기 완료 의견", "PRIORITY")
      ).toBe(true);

      // Re-editing recommendation marks dirty
      expect(
        computeEvaluationDirtyState(saved, initialDraft, "초기 완료 의견", "CONDITIONAL")
      ).toBe(true);
    });
  });

  describe("5. Regulatory Governance, Read-Only Compliance Reference, & Error Classification", () => {
    it("displays read-only KSN-COMPLIANCE-V1 reference and governance disclaimer", () => {
      const html = renderToStaticMarkup(
        React.createElement(ProductEvaluationTab, {
          productId: "prod-reg",
          initialData: {
            evaluation: buildEmptyProductEvaluation("prod-reg"),
            complianceReference: SAMPLE_COMPLIANCE_REF,
          },
        })
      );

      expect(html).toContain('data-testid="evaluation-governance-disclaimer"');
      expect(html).toContain("법적 판매 가능 여부는 Evaluation 점수만으로 판단할 수 없으며");
      expect(html).toContain('data-testid="compliance-reference-readonly"');
      expect(html).toContain("읽기 전용 참조 (Read-Only)");
      expect(html).toContain("COSMETIC");
      expect(html).toContain("VERIFIED");
      expect(html).toContain("LISTED");
      expect(html).toContain('data-testid="regulatory-status-btn-PENDING"');
      expect(html).toContain('data-testid="regulatory-status-btn-PASS"');
      expect(html).toContain('data-testid="regulatory-status-btn-FAIL"');
    });

    it("classifies all Foundation EvaluationErrorCode values into distinct UI feedback kinds", () => {
      expect(classifyEvaluationErrorCode("UNAUTHORIZED")).toBe("auth");
      expect(classifyEvaluationErrorCode("FORBIDDEN")).toBe("auth");
      expect(classifyEvaluationErrorCode("CONFLICT")).toBe("conflict");
      expect(classifyEvaluationErrorCode("VALIDATION_ERROR")).toBe("validation");
      expect(classifyEvaluationErrorCode("INCOMPLETE_CRITERIA")).toBe("validation");
      expect(classifyEvaluationErrorCode("MISSING_OVERALL_COMMENT")).toBe("validation");
      expect(classifyEvaluationErrorCode("MISSING_RECOMMENDATION")).toBe("validation");
      expect(classifyEvaluationErrorCode("INVALID_REGULATORY_STATUS")).toBe("validation");
      expect(classifyEvaluationErrorCode("DATABASE_ERROR")).toBe("network_or_db");
      expect(classifyEvaluationErrorCode("PRODUCT_NOT_FOUND")).toBe("network_or_db");
    });

    it("renders CONFLICT and AUTH error banners cleanly with non-destructive reload action on conflict", () => {
      const conflictHtml = renderToStaticMarkup(
        React.createElement(ProductEvaluationTab, {
          productId: "prod-conflict",
          initialData: {
            evaluation: buildEmptyProductEvaluation("prod-conflict"),
            complianceReference: SAMPLE_COMPLIANCE_REF,
          },
          initialLoadError: {
            errorCode: "CONFLICT",
            error: "다른 관리자가 방금 이 평가를 수정했습니다.",
          },
        })
      );
      expect(conflictHtml).toContain('data-testid="evaluation-feedback-conflict"');
      expect(conflictHtml).toContain('data-testid="evaluation-reload-latest-btn"');
      expect(conflictHtml).toContain("최신 데이터 불러오기");

      const authHtml = renderToStaticMarkup(
        React.createElement(ProductEvaluationTab, {
          productId: "prod-auth",
          initialData: null,
          initialLoadError: {
            errorCode: "FORBIDDEN",
            error: "상품 평가 기능은 K·SELECT 어드민만 접근할 수 있습니다.",
          },
        })
      );
      expect(authHtml).toContain('data-testid="evaluation-feedback-auth"');
      expect(authHtml).toContain("FORBIDDEN");
    });

    it("formats scores without trailing .0", () => {
      expect(formatEvaluationScore(100)).toBe("100");
      expect(formatEvaluationScore(88.0)).toBe("88");
      expect(formatEvaluationScore(87.5)).toBe("87.5");
      expect(formatEvaluationScore(null)).toBe("—");
    });
  });
});
