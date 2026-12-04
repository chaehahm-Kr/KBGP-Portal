import { Suspense } from "react";
import type { Metadata } from "next";
import { getPortalTenantContext } from "@/lib/company/dal";
import { getSignedFileUrl } from "@/lib/files/storage";
import { PortalProductsList } from "@/components/product/portal-products-list";
import { getBatchProductCategoryCompletions } from "@/lib/product/attribute-completion";
import { evaluateProductRegistrationStatus } from "@/lib/product/registration-status";
import { resolveEffectiveSku, cleanPlaceholderName } from "@/lib/product/types";
import { hasPortalPermission } from "@/lib/company/permissions";
import { AccessDeniedView } from "@/components/portal/access-denied";
import { resolveProductName } from "@/lib/product/name-resolver";

export const metadata: Metadata = {
  title: "제품 관리 | 파트너 포털",
};

export default async function ProductsPage() {
  const canRead = await hasPortalPermission("products", "read");
  if (!canRead) {
    return (
      <AccessDeniedView
        title="접근 권한이 없습니다."
        message="제품 관리 메뉴를 이용할 권한이 없습니다. 권한 조정을 원하시면 회사 관리자에게 문의해주세요."
      />
    );
  }

  const canCreateProduct = await hasPortalPermission("products", "write");

  const { companyId, supabase } = await getPortalTenantContext();

  let products: any[] | null = null;
  const { data: firstQueryProducts, error: queryError } = await supabase
    .from("products")
    .select("id, name, name_en, category, brand_id, letusto_sku, manufacture_sku, description, how_to_use, bullet_points, price_krw_retail, price_usd_fob, item_width, item_depth, item_height, item_weight, package_width, package_depth, package_height, package_weight, carton_pack_qty, carton_width, carton_depth, carton_height, carton_weight, price_additional_info, origin, upc, ean, selling_online, selling_offline, sales_link_1, sales_link_2, category_code, selection_status, sales_status, trading_status, status")
    .eq("company_id", companyId)
    .order("created_at", { ascending: false });

  if (queryError) {
    console.error("Products query error, trying select('*'):", queryError);
    const fallbackResult = await supabase
      .from("products")
      .select("*")
      .eq("company_id", companyId)
      .order("created_at", { ascending: false });
    products = fallbackResult.data;
  } else {
    products = firstQueryProducts;
  }

  const { data: brands } = await supabase
    .from("brands")
    .select("id, name, is_active")
    .eq("company_id", companyId);

  const brandNameById = new Map((brands ?? []).map((b) => [b.id, b.name]));
  const hasBrand = (brands ?? []).some((b) => b.id !== undefined && b.is_active !== false);

  // Fetch product images to display thumbnail
  const { data: productImages } = await supabase
    .from("product_images")
    .select("id, product_id, storage_path, position")
    .eq("company_id", companyId)
    .order("position", { ascending: true });

  // Fetch category & attribute completion status for all products
  let categoryCompletions = new Map<string, any>();
  try {
    categoryCompletions = await getBatchProductCategoryCompletions(
      (products ?? []).map((p) => ({
        id: p.id,
        category_code: p.category_code || null,
      })),
      supabase
    );
  } catch (err) {
    console.error("Portal products categoryCompletions error:", err);
  }

  const resolvedProducts = await Promise.all(
    (products ?? []).map(async (p) => {
      try {
        // Find all images for this product
        const prodImages = (productImages ?? [])
          .filter((img) => img.product_id === p.id)
          .sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
        
        const photoUrls: string[] = [];
        for (const img of prodImages) {
          if (img.storage_path) {
            try {
              const url = await getSignedFileUrl(img.storage_path);
              if (url) photoUrls.push(url);
            } catch {
              // Ignore
            }
          }
        }
        const photoUrl = photoUrls[0] || null;

        const adminOverrides = (p.price_additional_info as any)?.admin_overrides || {};
        const effectiveLetustoSku = resolveEffectiveSku(adminOverrides.letusto_sku, p.letusto_sku);
        const effectiveManufactureSku = resolveEffectiveSku(adminOverrides.manufacture_sku, p.manufacture_sku);

        const catCompletion = categoryCompletions.get(p.id) || null;
        // PROD-DATA-SYNC-001: Admin 과 같은 기준 — 이미지 행이 있으면 이미지 있음(주소 발급 실패와 무관)
        const hasImages = prodImages.length > 0;

        const effectiveDeletedAt = (p as any).deleted_at || (p.price_additional_info as any)?.deleted_at || null;

        // Unified Single Source of Truth Registration Evaluation
        const registrationEvaluation = evaluateProductRegistrationStatus({
          id: p.id,
          name: p.name,
          name_en: p.name_en,
          brand_id: p.brand_id,
          category_code: p.category_code,
          manufacture_sku: effectiveManufactureSku,
          origin: p.origin,
          description: p.description,
          how_to_use: p.how_to_use,
          bullet_points: p.bullet_points,
          price_krw_retail: p.price_krw_retail,
          price_usd_fob: p.price_usd_fob,
          item_width: p.item_width,
          item_depth: p.item_depth,
          item_height: p.item_height,
          item_weight: p.item_weight,
          package_width: p.package_width,
          package_depth: p.package_depth,
          package_height: p.package_height,
          package_weight: p.package_weight,
          carton_pack_qty: p.carton_pack_qty,
          carton_width: p.carton_width,
          carton_depth: p.carton_depth,
          carton_height: p.carton_height,
          carton_weight: p.carton_weight,
          upc: p.upc,
          ean: p.ean,
          selling_online: p.selling_online,
          sales_link_1: p.sales_link_1,
          deleted_at: effectiveDeletedAt,
          adminOverrides,
          hasImages,
          categoryCompletion: catCompletion,
        });

        // PROD-DATA-SYNC-001: Admin 과 같은 제품명 규칙(resolveProductName: Admin/Trading 영문 덮어쓰기 → 영문명 → 기본명)
        const cleanName = cleanPlaceholderName(resolveProductName(p)) ||
                          cleanPlaceholderName(adminOverrides.name) ||
                          cleanPlaceholderName(p.name);

        return {
          id: p.id,
          name: p.name,
          display_name: cleanName || "(제품명 미입력 Draft)",
          letusto_sku: effectiveLetustoSku,
          manufacture_sku: effectiveManufactureSku,
          category: p.category,
          brand_id: p.brand_id,
          brandName: brandNameById.get(p.brand_id) || "(미지정 브랜드)",
          photoUrl,
          photoUrls,
          is_draft: registrationEvaluation.isDraft,
          missing_fields: registrationEvaluation.missingFields,
          registration_status: registrationEvaluation.status,
          selection_status: p.selection_status || "UNREVIEWED",
          sales_status: p.sales_status || "PREPARING",
          trading_status: p.trading_status || (p.selection_status === "SELECTED" ? "active" : "inactive"),
          deleted_at: effectiveDeletedAt,
          category_code: p.category_code || null,
          category_completion: catCompletion,
        };
      } catch (prodErr) {
        console.error("Error resolving product for portal list:", p?.id, prodErr);
        const fallbackDeletedAt = (p as any)?.deleted_at || (p?.price_additional_info as any)?.deleted_at || null;
        return {
          id: p.id,
          name: p.name || "",
          display_name: p.name_en || p.name || "",
          letusto_sku: p.letusto_sku || "",
          manufacture_sku: p.manufacture_sku || "",
          category: p.category || "",
          brand_id: p.brand_id || "",
          brandName: brandNameById.get(p.brand_id) || "(미지정 브랜드)",
          photoUrl: null,
          is_draft: true,
          missing_fields: [],
          registration_status: "DRAFT" as const,
          selection_status: p.selection_status || "UNREVIEWED",
          sales_status: p.sales_status || "PREPARING",
          trading_status: p?.trading_status || (p?.selection_status === "SELECTED" ? "active" : "inactive"),
          deleted_at: fallbackDeletedAt,
          category_code: p.category_code || null,
          category_completion: null,
        };
      }
    })
  );

  return (
    <div className="w-full max-w-7xl">
      <Suspense fallback={<div className="p-8 text-center text-xs text-zinc-500">로딩 중...</div>}>
        <PortalProductsList initialProducts={resolvedProducts} hasBrand={hasBrand} canCreateProduct={canCreateProduct} />
      </Suspense>
    </div>
  );
}


