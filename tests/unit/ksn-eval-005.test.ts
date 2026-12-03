import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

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

import { AdminProductsList, type AdminProductItem } from "@/components/admin/admin-products-list";

function makeProduct(overrides: Partial<AdminProductItem> & { id: string }): AdminProductItem {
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
    selection_status: "SELECTED",
    sales_status: "ON_SALE",
    trading_status: "active",
    evaluation: null,
    ...overrides,
  };
}

describe("KSN-EVAL-005 — Integration Error Visibility & Listing Resilience", () => {
  it("renders a non-blocking Admin warning banner and error cell indicator when evaluationLoadError is set while keeping listing rows accessible", () => {
    const html = renderToStaticMarkup(
      React.createElement(AdminProductsList, {
        initialProducts: [makeProduct({ id: "prod-err-1", display_name: "Glow Serum" })],
        evaluationLoadError:
          "상품 평가 데이터를 불러오지 못했습니다. 기존 상품 목록은 정상 이용할 수 있으며, 잠시 후 새로고침해 주세요.",
      })
    );

    // Non-blocking warning banner present
    expect(html).toContain('data-testid="evaluation-load-error-banner"');
    expect(html).toContain('role="alert"');
    expect(html).toContain("상품 평가 데이터를 불러오지 못했습니다.");
    expect(html).toContain("다시 불러오기");

    // Existing Product Listing row remains accessible
    expect(html).toContain("Glow Serum");
    expect(html).toContain("LSKU-prod-err-1");

    // Cell indicates load failure instead of silently showing normal Not Evaluated or a fabricated score
    expect(html).toContain('data-testid="evaluation-error-prod-err-1"');
    expect(html).toContain("불러오기 실패");
    expect(html).not.toContain('data-testid="evaluation-empty-prod-err-1"');
    expect(html).not.toContain('data-testid="evaluation-score-prod-err-1"');
  });

  it("does not render the error banner during normal operation", () => {
    const html = renderToStaticMarkup(
      React.createElement(AdminProductsList, {
        initialProducts: [makeProduct({ id: "prod-ok-1", display_name: "Normal Serum" })],
        evaluationLoadError: null,
      })
    );

    expect(html).not.toContain('data-testid="evaluation-load-error-banner"');
    expect(html).toContain('data-testid="evaluation-empty-prod-ok-1"');
    expect(html).toContain("Normal Serum");
  });
});
