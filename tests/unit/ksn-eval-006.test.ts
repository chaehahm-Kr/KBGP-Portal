import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { EVALUATION_CRITERIA } from "@/lib/evaluation/rubric";
import { buildEmptyProductEvaluation, validateEvaluationSaveInput } from "@/lib/evaluation/scoring";
import type { EvaluationCriterionId, EvaluationItemInput } from "@/lib/evaluation/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), replace: vi.fn() }),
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

vi.mock("@/lib/evaluation/actions", () => ({
  adminGetProductEvaluation: vi.fn(),
  adminSaveProductEvaluation: vi.fn(),
  adminUpdateEvaluationRegulatoryStatus: vi.fn(),
}));

import { ProductEvaluationTab } from "@/components/admin/products/product-evaluation-tab";
import { AdminProductsList, type AdminProductItem } from "@/components/admin/admin-products-list";

function buildAll15(grade: "A" | "B" | "C" | "D" | "F" = "A") {
  const out: Partial<Record<EvaluationCriterionId, EvaluationItemInput>> = {};
  for (const c of EVALUATION_CRITERIA) {
    out[c.id] = { grade };
  }
  return out;
}

describe("KSN-EVAL-006 — Evaluation V1.1 Integrated Improvements", () => {
  it("Improvement 2: allows COMPLETE evaluation with empty or null overallComment when all 15 criteria and recommendation are set", () => {
    const resNull = validateEvaluationSaveInput({
      productId: "prod-1",
      mode: "COMPLETE",
      expectedVersion: 0,
      items: buildAll15("D"), // D grades without memo also allowed
      overallComment: null,
      recommendation: "HOLD",
    });
    expect(resNull.ok).toBe(true);
    if (resNull.ok) {
      expect(resNull.status).toBe("COMPLETED");
      expect(resNull.overallComment).toBeNull();
    }

    const resEmpty = validateEvaluationSaveInput({
      productId: "prod-1",
      mode: "COMPLETE",
      expectedVersion: 0,
      items: buildAll15("F"), // F grades without memo also allowed
      overallComment: "",
      recommendation: "CONDITIONAL",
    });
    expect(resEmpty.ok).toBe(true);

    // Still blocks when recommendation is missing
    const resNoRec = validateEvaluationSaveInput({
      productId: "prod-1",
      mode: "COMPLETE",
      expectedVersion: 0,
      items: buildAll15("A"),
      overallComment: "Optional comment present",
      recommendation: null,
    });
    expect(resNoRec.ok).toBe(false);
    if (!resNoRec.ok) {
      expect(resNoRec.errorCode).toBe("MISSING_RECOMMENDATION");
    }
  });

  it("Improvements 2, 4, 5: renders cleaned-up Summary, dedicated Product Status Sync, dedicated Regulatory section, and Optional Overall Comment", () => {
    const evalRecord = {
      ...buildEmptyProductEvaluation("prod-ui-1"),
      exists: true,
      status: "COMPLETED" as const,
      totalScore: 88,
      formattedTotalScore: "88",
      completedItemCount: 15,
      recommendation: "PRIORITY" as const,
      regulatoryStatus: "PASS" as const,
      lastModifiedByName: "Alice Admin",
      lastSavedAt: "2026-12-02T22:00:00.000Z",
    };

    const html = renderToStaticMarkup(
      React.createElement(ProductEvaluationTab, {
        productId: "prod-ui-1",
        initialData: {
          evaluation: evalRecord,
          complianceReference: {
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
          },
        },
        selectionStatus: "UNDER_REVIEW",
        tradingStatus: "inactive",
        onUpdateProductStatus: vi.fn(async () => ({ ok: true })),
      })
    );

    // Improvement 5: Last Modified By area no longer mixes in "규제 판정:"
    const lastModIdx = html.indexOf('data-testid="evaluation-last-modified-by"');
    const productStatusIdx = html.indexOf('data-testid="evaluation-product-status-section"');
    const regSectionIdx = html.indexOf('data-testid="evaluation-regulatory-section"');
    const firstCategoryIdx = html.indexOf('data-testid="evaluation-category-CUSTOMER_FIT"');

    expect(lastModIdx).toBeGreaterThan(-1);
    expect(productStatusIdx).toBeGreaterThan(lastModIdx);
    expect(regSectionIdx).toBeGreaterThan(productStatusIdx);
    expect(firstCategoryIdx).toBeGreaterThan(regSectionIdx);

    const lastModCardSlice = html.slice(lastModIdx, productStatusIdx);
    expect(lastModCardSlice).not.toContain("규제 판정:");

    // Improvement 4: Product Selection & Operational Status selects rendered
    expect(html).toContain('data-testid="evaluation-selection-status-select"');
    expect(html).toContain('data-testid="evaluation-trading-status-select"');

    // Improvement 2: Overall Comment labeled optional (선택)
    expect(html).toContain("종합 평가 의견 (Overall Comment)");
    expect(html).toContain("(선택)");
  });

  it("Improvement 1: renders compact Admin Products Listing with line-clamp-2 product name and numeric-only Evaluation", () => {
    const item: AdminProductItem = {
      id: "prod-list-1",
      name: "Very Long Product Name That Should Clamp To Two Lines Cleanly",
      display_name: "Very Long Product Name That Should Clamp To Two Lines Cleanly",
      manufacture_sku: "MSKU-1",
      display_manufacture_sku: "MSKU-1",
      letusto_sku: "LSKU-1",
      parent_sku: null,
      child_sku: null,
      category: "SKINCARE",
      brand_id: "b1",
      company_id: "c1",
      companyName: "Company A",
      brandName: "Brand A",
      photoUrl: null,
      is_draft: false,
      deleted_at: null,
      selection_status: "SELECTED",
      sales_status: "ON_SALE",
      trading_status: "active",
      evaluation: {
        productId: "prod-list-1",
        status: "COMPLETED",
        completedScore: 91.5,
        displayScore: "91.5",
        completedItemCount: 15,
        regulatoryStatus: "PASS",
        recommendation: "PRIORITY",
        lastSavedAt: "2026-12-02T22:00:00.000Z",
        lastModifiedByName: "Admin",
        deepLinkHref: "/admin/products/prod-list-1?tab=evaluation",
      },
    };

    const html = renderToStaticMarkup(
      React.createElement(AdminProductsList, { initialProducts: [item] })
    );

    expect(html).toContain("line-clamp-2");
    expect(html).toContain(">91.5<");
    expect(html).not.toContain("91.5/100");
    expect(html).toContain("sticky right-0");
  });
});
