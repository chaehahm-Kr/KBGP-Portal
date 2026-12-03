import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import {
  buildEvaluationDeepLink,
  toProductListingEvaluationSummary,
} from "@/lib/evaluation/scoring";
import type { ProductListingEvaluationSummary } from "@/lib/evaluation/types";

// Mock Next.js client navigation & server actions imported by AdminProductsList
vi.mock("next/navigation", () => ({
  useRouter: () => ({
    push: vi.fn(),
    refresh: vi.fn(),
    replace: vi.fn(),
  }),
  useSearchParams: () => new URLSearchParams(),
}));

vi.mock("next/link", () => ({
  default: ({ href, children, ...rest }: any) =>
    React.createElement("a", { href: typeof href === "string" ? href : String(href), ...rest }, children),
}));

vi.mock("@/lib/product/admin-actions", () => ({
  adminUpdateProductOverrides: vi.fn(),
  adminBulkSoftDeleteProducts: vi.fn(),
  adminRestoreProduct: vi.fn(),
}));

import {
  AdminProductsList,
  filterAndSortAdminProducts,
  resolveProductEvaluationDisplay,
  type AdminProductItem,
  type AdminProductsFilterSortOptions,
} from "@/components/admin/admin-products-list";

function makeProduct(
  overrides: Partial<AdminProductItem> & { id: string }
): AdminProductItem {
  return {
    name: `Product ${overrides.id}`,
    display_name: `Product ${overrides.id}`,
    manufacture_sku: `MSKU-${overrides.id}`,
    display_manufacture_sku: `MSKU-${overrides.id}`,
    letusto_sku: `LSKU-${overrides.id}`,
    parent_sku: null,
    child_sku: null,
    category: "SKINCARE",
    brand_id: "brand-1",
    company_id: "company-1",
    companyName: "K-Beauty Co",
    brandName: "GlowLab",
    brandCode: "GLW",
    photoUrl: null,
    is_draft: false,
    deleted_at: null,
    selection_status: "UNREVIEWED",
    sales_status: "PREPARING",
    trading_status: "inactive",
    category_code: "CAT-01",
    category_full_path: "스킨케어 > 세럼",
    completeness_rate: 85,
    missing_fields: [],
    category_completion: {
      categoryComplete: true,
      requiredAttributesComplete: true,
      completionPercent: 85,
    },
    updated_at: "2026-12-01T12:00:00Z",
    last_updated_by_name: "Admin User",
    last_updated_source: "ADMIN",
    admin_read_at: "2026-12-01T12:00:00Z",
    evaluation: toProductListingEvaluationSummary(overrides.id, null),
    ...overrides,
  };
}

const DEFAULT_FILTER_OPTIONS: AdminProductsFilterSortOptions = {
  searchTerm: "",
  selectedBrandFilter: "",
  selectedCategory: "all",
  selectedRegStatuses: ["active", "draft"],
  selectedSelectionStatus: "all",
  selectedTradingStatus: "all",
  selectedEvaluationStatus: "all",
  evaluationSort: "default",
};

describe("KSN-EVAL-004: Admin Products Listing Evaluation Integration", () => {
  describe("1. Evaluation Display Contract & Formatting", () => {
    it("displays integer and decimal scores for COMPLETED evaluations without /100", () => {
      const evalDecimal = toProductListingEvaluationSummary("p-1", {
        status: "COMPLETED",
        total_score: 87.5,
        completed_item_count: 15,
      });
      const evalInteger = toProductListingEvaluationSummary("p-2", {
        status: "COMPLETED",
        total_score: 92.0,
        completed_item_count: 15,
      });
      const evalPerfect = toProductListingEvaluationSummary("p-3", {
        status: "COMPLETED",
        total_score: 100,
        completed_item_count: 15,
      });

      const d1 = resolveProductEvaluationDisplay("p-1", evalDecimal);
      const d2 = resolveProductEvaluationDisplay("p-2", evalInteger);
      const d3 = resolveProductEvaluationDisplay("p-3", evalPerfect);

      expect(d1.status).toBe("COMPLETED");
      expect(d1.isCompleted).toBe(true);
      expect(d1.completedScore).toBe(87.5);
      expect(d1.displayText).toBe("87.5");
      expect(d1.displayText).not.toContain("/100");

      expect(d2.displayText).toBe("92");
      expect(d2.displayText).not.toContain("/100");

      expect(d3.displayText).toBe("100");
      expect(d3.displayText).not.toContain("/100");
    });

    it("strips /100 if a malformed displayScore is ever provided", () => {
      const malformed: ProductListingEvaluationSummary = {
        productId: "p-bad",
        status: "COMPLETED",
        completedScore: 88,
        displayScore: "88/100",
        completedItemCount: 15,
        regulatoryStatus: "PASS",
        recommendation: "PRIORITY",
        lastSavedAt: null,
        lastModifiedByName: null,
        deepLinkHref: buildEvaluationDeepLink("p-bad"),
      };

      const display = resolveProductEvaluationDisplay("p-bad", malformed);
      expect(display.displayText).toBe("88");
      expect(display.displayText).not.toContain("/100");
    });

    it("displays 'In Progress' for IN_PROGRESS and NEVER exposes partial score", () => {
      const evalInProgress = toProductListingEvaluationSummary("p-prog", {
        status: "IN_PROGRESS",
        total_score: 64.5,
        completed_item_count: 8,
      });

      const display = resolveProductEvaluationDisplay("p-prog", evalInProgress);
      expect(display.status).toBe("IN_PROGRESS");
      expect(display.isCompleted).toBe(false);
      expect(display.completedScore).toBeNull();
      expect(display.displayText).toBe("In Progress");
      expect(display.isClickable).toBe(true);
      expect(display.deepLinkHref).toBe("/admin/products/p-prog?tab=evaluation");
    });

    it("displays '—' for NOT_EVALUATED or missing evaluation summary", () => {
      const dNotEval = resolveProductEvaluationDisplay(
        "p-none",
        toProductListingEvaluationSummary("p-none", null)
      );
      const dUndefined = resolveProductEvaluationDisplay("p-undef", undefined);

      expect(dNotEval.status).toBe("NOT_EVALUATED");
      expect(dNotEval.isCompleted).toBe(false);
      expect(dNotEval.completedScore).toBeNull();
      expect(dNotEval.displayText).toBe("—");
      expect(dNotEval.isClickable).toBe(false);

      expect(dUndefined.status).toBe("NOT_EVALUATED");
      expect(dUndefined.displayText).toBe("—");
    });

    it("builds evaluation deep links using Foundation buildEvaluationDeepLink()", () => {
      const dCompleted = resolveProductEvaluationDisplay(
        "prod-abc",
        toProductListingEvaluationSummary("prod-abc", {
          status: "COMPLETED",
          total_score: 91,
          completed_item_count: 15,
        })
      );
      const dInProgress = resolveProductEvaluationDisplay(
        "prod-xyz",
        toProductListingEvaluationSummary("prod-xyz", {
          status: "IN_PROGRESS",
          total_score: 40,
          completed_item_count: 6,
        })
      );

      expect(dCompleted.deepLinkHref).toBe(buildEvaluationDeepLink("prod-abc"));
      expect(dCompleted.deepLinkHref).toBe("/admin/products/prod-abc?tab=evaluation");
      expect(dInProgress.deepLinkHref).toBe(buildEvaluationDeepLink("prod-xyz"));
      expect(dInProgress.deepLinkHref).toBe("/admin/products/prod-xyz?tab=evaluation");
    });
  });

  describe("2. Evaluation Filtering & Sorting", () => {
    const sampleProducts: AdminProductItem[] = [
      makeProduct({
        id: "p-unrated-1",
        display_name: "Unrated Cleanser",
        selection_status: "UNREVIEWED",
        trading_status: "inactive",
        evaluation: toProductListingEvaluationSummary("p-unrated-1", null),
      }),
      makeProduct({
        id: "p-score-72",
        display_name: "Hydra Serum",
        selection_status: "UNDER_REVIEW",
        trading_status: "inactive",
        evaluation: toProductListingEvaluationSummary("p-score-72", {
          status: "COMPLETED",
          total_score: 72,
          completed_item_count: 15,
        }),
      }),
      makeProduct({
        id: "p-inprog-1",
        display_name: "Calm Toner",
        selection_status: "UNDER_REVIEW",
        trading_status: "inactive",
        evaluation: toProductListingEvaluationSummary("p-inprog-1", {
          status: "IN_PROGRESS",
          total_score: 95, // Must NEVER be used for sorting!
          completed_item_count: 10,
        }),
      }),
      makeProduct({
        id: "p-score-94.5",
        display_name: "Glow Ampoule",
        selection_status: "SELECTED",
        trading_status: "active",
        evaluation: toProductListingEvaluationSummary("p-score-94.5", {
          status: "COMPLETED",
          total_score: 94.5,
          completed_item_count: 15,
        }),
      }),
      makeProduct({
        id: "p-score-87.5",
        display_name: "Barrier Cream",
        selection_status: "SELECTED",
        trading_status: "active",
        evaluation: toProductListingEvaluationSummary("p-score-87.5", {
          status: "COMPLETED",
          total_score: 87.5,
          completed_item_count: 15,
        }),
      }),
      makeProduct({
        id: "p-unrated-2",
        display_name: "Unrated Mask",
        selection_status: "SELECTED",
        trading_status: "active",
        evaluation: undefined,
      }),
    ];

    it("filters by Evaluation Status: All / Not Evaluated / In Progress / Completed", () => {
      const all = filterAndSortAdminProducts(sampleProducts, {
        ...DEFAULT_FILTER_OPTIONS,
        selectedEvaluationStatus: "all",
      });
      expect(all).toHaveLength(6);

      const notEval = filterAndSortAdminProducts(sampleProducts, {
        ...DEFAULT_FILTER_OPTIONS,
        selectedEvaluationStatus: "NOT_EVALUATED",
      });
      expect(notEval.map((p) => p.id)).toEqual(["p-unrated-1", "p-unrated-2"]);

      const inProg = filterAndSortAdminProducts(sampleProducts, {
        ...DEFAULT_FILTER_OPTIONS,
        selectedEvaluationStatus: "IN_PROGRESS",
      });
      expect(inProg.map((p) => p.id)).toEqual(["p-inprog-1"]);

      const completed = filterAndSortAdminProducts(sampleProducts, {
        ...DEFAULT_FILTER_OPTIONS,
        selectedEvaluationStatus: "COMPLETED",
      });
      expect(completed.map((p) => p.id)).toEqual([
        "p-score-72",
        "p-score-94.5",
        "p-score-87.5",
      ]);
    });

    it("sorts Highest Score with COMPLETED scores descending and non-completed items consistently after", () => {
      const sorted = filterAndSortAdminProducts(sampleProducts, {
        ...DEFAULT_FILTER_OPTIONS,
        evaluationSort: "score_desc",
      });

      expect(sorted.map((p) => p.id)).toEqual([
        "p-score-94.5",
        "p-score-87.5",
        "p-score-72",
        "p-unrated-1",
        "p-inprog-1",
        "p-unrated-2",
      ]);
    });

    it("sorts Lowest Score with COMPLETED scores ascending and non-completed items consistently after", () => {
      const sorted = filterAndSortAdminProducts(sampleProducts, {
        ...DEFAULT_FILTER_OPTIONS,
        evaluationSort: "score_asc",
      });

      expect(sorted.map((p) => p.id)).toEqual([
        "p-score-72",
        "p-score-87.5",
        "p-score-94.5",
        "p-unrated-1",
        "p-inprog-1",
        "p-unrated-2",
      ]);
    });

    it("combines Evaluation status filter and score sort with existing search, selection, trading, and registration filters", () => {
      const combined = filterAndSortAdminProducts(sampleProducts, {
        ...DEFAULT_FILTER_OPTIONS,
        selectedSelectionStatus: "SELECTED",
        selectedTradingStatus: "active",
        selectedEvaluationStatus: "COMPLETED",
        evaluationSort: "score_desc",
      });
      expect(combined.map((p) => p.id)).toEqual(["p-score-94.5", "p-score-87.5"]);

      const withSearch = filterAndSortAdminProducts(sampleProducts, {
        ...DEFAULT_FILTER_OPTIONS,
        searchTerm: "barrier",
        selectedSelectionStatus: "SELECTED",
        selectedEvaluationStatus: "COMPLETED",
        evaluationSort: "score_asc",
      });
      expect(withSearch.map((p) => p.id)).toEqual(["p-score-87.5"]);
    });

    it("preserves existing registration status filter (draft / deleted) when combined with Evaluation", () => {
      const withDraftAndDeleted = [
        ...sampleProducts,
        makeProduct({
          id: "p-draft-eval",
          is_draft: true,
          evaluation: toProductListingEvaluationSummary("p-draft-eval", {
            status: "COMPLETED",
            total_score: 99,
            completed_item_count: 15,
          }),
        }),
        makeProduct({
          id: "p-deleted-eval",
          deleted_at: "2026-12-01T00:00:00Z",
          evaluation: toProductListingEvaluationSummary("p-deleted-eval", {
            status: "COMPLETED",
            total_score: 100,
            completed_item_count: 15,
          }),
        }),
      ];

      // Default reg status excludes deleted
      const activeAndDraft = filterAndSortAdminProducts(withDraftAndDeleted, {
        ...DEFAULT_FILTER_OPTIONS,
        selectedEvaluationStatus: "COMPLETED",
        evaluationSort: "score_desc",
      });
      expect(activeAndDraft.map((p) => p.id)).toEqual([
        "p-draft-eval",
        "p-score-94.5",
        "p-score-87.5",
        "p-score-72",
      ]);

      // Deleted only
      const deletedOnly = filterAndSortAdminProducts(withDraftAndDeleted, {
        ...DEFAULT_FILTER_OPTIONS,
        selectedRegStatuses: ["deleted"],
        selectedEvaluationStatus: "COMPLETED",
      });
      expect(deletedOnly.map((p) => p.id)).toEqual(["p-deleted-eval"]);
    });
  });

  describe("3. Rendered Listing HTML & Regression Verification", () => {
    it("renders Evaluation column next to 선정 상태 with correct links, formats, no /100, and preserves existing columns & sticky actions", () => {
      const products: AdminProductItem[] = [
        makeProduct({
          id: "p-comp-dec",
          display_name: "Decimal Score Item",
          selection_status: "UNREVIEWED",
          trading_status: "inactive",
          completeness_rate: 80,
          category_completion: {
            categoryComplete: true,
            requiredAttributesComplete: true,
            completionPercent: 80,
          },
          evaluation: toProductListingEvaluationSummary("p-comp-dec", {
            status: "COMPLETED",
            total_score: 87.5,
            completed_item_count: 15,
          }),
        }),
        makeProduct({
          id: "p-comp-int",
          display_name: "Integer Score Item",
          selection_status: "SELECTED",
          trading_status: "active",
          evaluation: toProductListingEvaluationSummary("p-comp-int", {
            status: "COMPLETED",
            total_score: 92,
            completed_item_count: 15,
          }),
        }),
        makeProduct({
          id: "p-prog",
          display_name: "In Progress Item",
          evaluation: toProductListingEvaluationSummary("p-prog", {
            status: "IN_PROGRESS",
            total_score: 55,
            completed_item_count: 7,
          }),
        }),
        makeProduct({
          id: "p-empty",
          display_name: "Not Evaluated Item",
          evaluation: undefined,
        }),
      ];

      const html = renderToStaticMarkup(
        React.createElement(AdminProductsList, { initialProducts: products })
      );

      // Column order inside <thead>: 선정 상태 immediately followed by Evaluation, then 운영 상태
      const theadMatch = html.match(/<thead>[\s\S]*?<\/thead>/);
      expect(theadMatch).not.toBeNull();
      const theadHtml = theadMatch![0];
      const selectionThIdx = theadHtml.indexOf(">선정 상태<");
      const evalThIdx = theadHtml.indexOf(">Evaluation<");
      const tradingThIdx = theadHtml.indexOf(">운영 상태<");
      expect(selectionThIdx).toBeGreaterThan(-1);
      expect(evalThIdx).toBeGreaterThan(selectionThIdx);
      expect(tradingThIdx).toBeGreaterThan(evalThIdx);

      // Separate column from 속성 완성도 (%)
      expect(html).toContain(">속성 완성도<");
      expect(html).toContain("80%");

      // Completed scores rendered with deep link and without /100
      expect(html).toContain('href="/admin/products/p-comp-dec?tab=evaluation"');
      expect(html).toContain('data-testid="evaluation-score-p-comp-dec"');
      expect(html).toContain(">87.5<");
      expect(html).toContain('href="/admin/products/p-comp-int?tab=evaluation"');
      expect(html).toContain(">92<");
      expect(html).not.toContain("/100");

      // In Progress rendered with deep link and NEVER exposes partial score 55
      expect(html).toContain('href="/admin/products/p-prog?tab=evaluation"');
      expect(html).toContain('data-testid="evaluation-in-progress-p-prog"');
      expect(html).toContain(">In Progress<");

      // Not Evaluated rendered as em-dash without link
      expect(html).toContain('data-testid="evaluation-empty-p-empty"');
      expect(html).toContain(">—<");

      // Filter & sort controls present
      expect(html).toContain("Evaluation Status");
      expect(html).toContain("Not Evaluated");
      expect(html).toContain("Completed");
      expect(html).toContain("Highest Score");
      expect(html).toContain("Lowest Score");

      // Existing sticky action column and detail/edit links preserved
      expect(html).toContain("sticky right-0");
      expect(html).toContain('href="/admin/products/p-comp-dec"');
      expect(html).toContain("상세/수정");

      // Evaluation score never auto-mutates existing selection/trading status
      expect(products[0].selection_status).toBe("UNREVIEWED");
      expect(products[0].trading_status).toBe("inactive");
    });
  });
});
