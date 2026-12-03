import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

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

import {
  AdminProductsList,
  filterAndSortAdminProducts,
  type AdminProductItem,
} from "@/components/admin/admin-products-list";

function makeProduct(overrides: Partial<AdminProductItem> & { id: string }): AdminProductItem {
  return {
    name: "Seedlab Snail Repair Ampoule 30ml Extra Long Product Title For Two Line Clamping Verification",
    display_name: "Seedlab Snail Repair Ampoule 30ml Extra Long Product Title For Two Line Clamping Verification",
    manufacture_sku: "SL-SNAIL-AMP-30ML-KR",
    display_manufacture_sku: "SL-SNAIL-AMP-30ML-KR",
    letusto_sku: "KSN-SLAB-00012",
    parent_sku: null,
    child_sku: null,
    category: "SKINCARE",
    brand_id: "b1",
    company_id: "c1",
    companyName: "Seedlab Korea Co., Ltd.",
    brandName: "Seedlab",
    photoUrl: null,
    is_draft: false,
    deleted_at: null,
    selection_status: "SELECTED",
    sales_status: "ON_SALE",
    trading_status: "active",
    category_code: "SK-SERUM",
    category_full_path: "스킨케어 > 에센스/세럼 > 수분/진정 앰플",
    evaluation: {
      productId: overrides.id,
      status: "COMPLETED",
      completedScore: 92.5,
      displayScore: "92.5",
      completedItemCount: 15,
      regulatoryStatus: "PASS",
      recommendation: "PRIORITY",
      lastSavedAt: "2026-12-02T22:00:00.000Z",
      lastModifiedByName: "Admin",
      deepLinkHref: `/admin/products/${overrides.id}?tab=evaluation`,
    },
    ...overrides,
  };
}

describe("KSN-EVAL-007 — Product Listing SKU Visibility & Column Layout Optimization", () => {
  it("removes the Company Name column while preserving exact 13-column order, expanded SKU copy buttons, and 2-line product name", () => {
    const prod = makeProduct({ id: "prod-sku-1" });
    const html = renderToStaticMarkup(
      React.createElement(AdminProductsList, { initialProducts: [prod] })
    );

    // Slice <thead>...</thead> to verify exact 13-column header order
    const theadMatch = html.match(/<thead>[\s\S]*?<\/thead>/);
    expect(theadMatch).toBeTruthy();
    const theadHtml = theadMatch![0];

    // Company Name column header removed
    expect(theadHtml).not.toContain(">회사명<");

    // Recommended 13-column order preserved
    const headers = [
      ">사진<",
      ">Letusto SKU<",
      ">브랜드 SKU<",
      ">제품명<",
      ">브랜드<",
      ">속성 완성도<",
      ">등록 상태<",
      ">선정 상태<",
      ">Evaluation<",
      ">운영 상태<",
      ">최종 수정<",
      "관리",
    ];
    let prevIdx = -1;
    for (const h of headers) {
      const idx = theadHtml.indexOf(h);
      expect(idx).toBeGreaterThan(prevIdx);
      prevIdx = idx;
    }

    // Expanded Letusto SKU & Brand SKU with hover full-value title and copy button
    expect(html).toContain('data-testid="copy-letusto-sku-prod-sku-1"');
    expect(html).toContain('title="KSN-SLAB-00012 (클릭하여 복사)"');
    expect(html).toContain('data-testid="copy-brand-sku-prod-sku-1"');
    expect(html).toContain('title="SL-SNAIL-AMP-30ML-KR (클릭하여 복사)"');

    // Product name max 2 lines with full hover title + 1-line truncated category path
    expect(html).toContain("line-clamp-2");
    expect(html).toContain(`title="${prod.display_name}"`);
    expect(html).toContain('title="스킨케어 &gt; 에센스/세럼 &gt; 수분/진정 앰플"');

    // Evaluation numeric only (no /100) + Sticky right action column
    expect(html).toContain(">92.5<");
    expect(html).not.toContain("92.5/100");
    expect(html).toContain("sticky right-0");
  });

  it("preserves searching by Company Name even after removing the Company Name column", () => {
    const p1 = makeProduct({ id: "p1", companyName: "Alpha Beauty Inc." });
    const p2 = makeProduct({ id: "p2", companyName: "Beta Cosmetics Corp." });

    const filtered = filterAndSortAdminProducts([p1, p2], {
      searchTerm: "beta cosmetics",
      selectedBrandFilter: "",
      selectedCategory: "all",
      selectedRegStatuses: ["active", "draft"],
      selectedSelectionStatus: "all",
      selectedTradingStatus: "all",
      selectedEvaluationStatus: "all",
      evaluationSort: "default",
    });

    expect(filtered.map((p) => p.id)).toEqual(["p2"]);
  });
});
