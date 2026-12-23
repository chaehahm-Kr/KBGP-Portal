import type { Metadata } from "next";
import { verifyAdminSession, getAdminStaffContext } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { isAdminBulkImportAuthorized } from "@/lib/product/admin-bulk-import-helpers";
import { getSignedFileUrl } from "@/lib/files/storage";
import { AdminProductsList } from "@/components/admin/admin-products-list";
import { evaluateProductRegistrationStatus } from "@/lib/product/registration-status";
import { getBatchProductCategoryCompletions } from "@/lib/product/attribute-completion";
import { resolveEffectiveSku } from "@/lib/product/types";
import { resolveProductName } from "@/lib/product/name-resolver";
import { adminGetBatchProductEvaluations } from "@/lib/evaluation/actions";
import { toProductListingEvaluationSummary } from "@/lib/evaluation/scoring";
import type { ProductListingEvaluationSummary } from "@/lib/evaluation/types";
import { fetchAllRows } from "@/lib/supabase/fetch-all";

export const metadata: Metadata = {
  title: "제품 관리 | K SELECT NETWORK 어드민",
};

export default async function AdminProductsPage() {
  const session = await verifyAdminSession();
  const staff = await getAdminStaffContext();
  const admin = createAdminClient();

  const { data: staffRoleRows } = await admin
    .from("staff_roles")
    .select("role")
    .eq("staff_id", session.userId);
  const canBulkImport = isAdminBulkImportAuthorized({
    isSuperAdmin: staff.isSuperAdmin,
    baseRole: staff.baseRole,
    roles: (staffRoleRows ?? []).map((r: any) => String(r.role)),
  });

  // 1. Fetch all products from all companies
  // PROD-DATA-SYNC-001: 1,000행 제한에 잘리지 않도록 끝까지 가져온다
  const { data: products } = await fetchAllRows<any>((from, to) =>
    admin
      .from("products")
      .select("*")
      .order("created_at", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to)
  );

  // 2. Fetch all companies for name mapping
  const { data: companies } = await admin
    .from("companies")
    .select("id, name");
  const companyNameById = new Map((companies ?? []).map((c) => [c.id, c.name]));

  // 3. Fetch all brands for name & code mapping
  const { data: brands } = await admin
    .from("brands")
    .select("id, name, brand_code");
  const brandNameById = new Map((brands ?? []).map((b) => [b.id, b.name]));
  const brandCodeById = new Map((brands ?? []).map((b) => [b.id, (b as any).brand_code || null]));

  // 4. Fetch all categories to build full path mappings
  const { data: dbCategories } = await admin
    .from("categories")
    .select("code, name_ko, parent_code, depth");
  const categoryMap = new Map((dbCategories ?? []).map((c) => [c.code, c]));

  const getCategoryFullPath = (code: string | null | undefined): string => {
    if (!code) return "";
    const path: string[] = [];
    let current = categoryMap.get(code);
    while (current) {
      path.unshift(current.name_ko);
      current = current.parent_code ? categoryMap.get(current.parent_code) : undefined;
    }
    return path.join(" > ");
  };

  // 5. Fetch first images (lowest position) for products to display thumbnail
  const { data: productImages } = await fetchAllRows<any>((from, to) =>
    admin
      .from("product_images")
      .select("id, product_id, storage_path, position")
      .order("position", { ascending: true })
      .order("id", { ascending: true })
      .range(from, to)
  );

  // 6. Fetch batch category & attribute completion status (Single Source of Truth)
  let categoryCompletions = new Map<string, any>();
  try {
    categoryCompletions = await getBatchProductCategoryCompletions(
      (products ?? []).map((p) => ({
        id: p.id,
        category_code: p.category_code || null,
      })),
      admin
    );
  } catch (err) {
    console.error("Admin products categoryCompletions error:", err);
  }

  // 7. KSN-EVAL-004 / KSN-EVAL-005: Batch-fetch Evaluation summaries (zero N+1 queries)
  //    with explicit non-blocking error visibility if batch load fails.
  let evaluationSummaries: Record<string, ProductListingEvaluationSummary> = {};
  let evaluationLoadError: string | null = null;
  try {
    const productIds = (products ?? []).map((p) => p.id);
    if (productIds.length > 0) {
      const evalRes = await adminGetBatchProductEvaluations(productIds);
      if (evalRes.ok) {
        evaluationSummaries = evalRes.data;
      } else {
        console.error(
          "[KSN-EVAL] Admin products evaluation batch error:",
          evalRes.errorCode,
          evalRes.error
        );
        evaluationLoadError =
          "상품 평가 데이터를 불러오지 못했습니다. 기존 상품 목록은 정상 이용할 수 있으며, 잠시 후 새로고침해 주세요.";
      }
    }
  } catch (err) {
    console.error("[KSN-EVAL] Admin products evaluation batch unexpected error:", err);
    evaluationLoadError =
      "상품 평가 데이터를 불러오는 중 일시적인 오류가 발생했습니다. 기존 상품 목록은 정상 이용할 수 있습니다.";
  }

  const resolvedProducts = await Promise.all(
    (products ?? []).map(async (p) => {
      try {
        // Find the first image for this product
        const firstImage = (productImages ?? []).find((img) => img.product_id === p.id);
        let photoUrl: string | null = null;
        if (firstImage?.storage_path) {
          try {
            const { data } = await admin.storage
              .from("company-uploads")
              .createSignedUrl(firstImage.storage_path, 3600);
            photoUrl = data?.signedUrl || null;
          } catch {
            // Ignore signed URL error
          }
        }

        const adminOverrides = (p.price_additional_info as any)?.admin_overrides || {};
        const effectiveManufactureSku = resolveEffectiveSku(adminOverrides.manufacture_sku, p.manufacture_sku);
        const effectiveLetustoSku = resolveEffectiveSku(adminOverrides.letusto_sku, p.letusto_sku);

        const hasImages = (productImages ?? []).some((img) => img.product_id === p.id);
        const catCompletion = categoryCompletions.get(p.id) || null;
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

        const authoritativeName = resolveProductName(p);

        return {
          id: p.id,
          name: authoritativeName,
          display_name: authoritativeName,
          manufacture_sku: p.manufacture_sku,
          display_manufacture_sku: effectiveManufactureSku,
          letusto_sku: effectiveLetustoSku,
          parent_sku: adminOverrides.parent_sku !== undefined ? adminOverrides.parent_sku : p.parent_sku,
          child_sku: adminOverrides.child_sku !== undefined ? adminOverrides.child_sku : p.child_sku,
          category: p.category,
          brand_id: p.brand_id,
          company_id: p.company_id,
          companyName: companyNameById.get(p.company_id) || "(미지정 회사)",
          brandName: brandNameById.get(p.brand_id) || "(미지정 브랜드)",
          brandCode: brandCodeById.get(p.brand_id) || null,
          photoUrl,
          is_draft: registrationEvaluation.isDraft,
          missing_fields: registrationEvaluation.missingFields,
          registration_status: registrationEvaluation.status,
          deleted_at: effectiveDeletedAt,
          updated_at: (p as any).updated_at || null,
          last_updated_by_name: (p as any).last_updated_by_name || null,
          last_updated_source: (p as any).last_updated_source || null,
          selection_status: p.selection_status || "UNREVIEWED",
          sales_status: p.sales_status || "PREPARING",
          trading_status: p.trading_status || (p.selection_status === "SELECTED" ? "active" : "inactive"),
          category_code: p.category_code || null,
          category_full_path: p.category_code ? getCategoryFullPath(p.category_code) : null,
          completeness_rate: catCompletion?.completionPercent ?? 0,
          category_completion: catCompletion,
          admin_read_at: (p as any).admin_read_at || null,
          evaluation: evaluationLoadError
            ? null
            : (evaluationSummaries[p.id] ?? toProductListingEvaluationSummary(p.id, null)),
        };
      } catch (prodErr) {
        console.error("Error resolving product for admin list:", p?.id, prodErr);
        const fallbackDeletedAt = (p as any)?.deleted_at || (p?.price_additional_info as any)?.deleted_at || null;
        return {
          id: p.id,
          name: p.name || "",
          display_name: p.name_en || p.name || "",
          manufacture_sku: p.manufacture_sku || null,
          display_manufacture_sku: p.manufacture_sku || null,
          letusto_sku: p.letusto_sku || null,
          parent_sku: p.parent_sku || null,
          child_sku: p.child_sku || null,
          category: p.category || "",
          brand_id: p.brand_id || "",
          company_id: p.company_id || "",
          companyName: companyNameById.get(p.company_id) || "(미지정 회사)",
          brandName: brandNameById.get(p.brand_id) || "(미지정 브랜드)",
          brandCode: brandCodeById.get(p.brand_id) || null,
          photoUrl: null,
          is_draft: true,
          missing_fields: [],
          registration_status: "DRAFT" as const,
          deleted_at: fallbackDeletedAt,
          updated_at: (p as any)?.updated_at || null,
          last_updated_by_name: null,
          last_updated_source: null,
          selection_status: p?.selection_status || "UNREVIEWED",
          sales_status: p?.sales_status || "PREPARING",
          trading_status: p?.trading_status || (p?.selection_status === "SELECTED" ? "active" : "inactive"),
          category_code: p?.category_code || null,
          category_full_path: null,
          completeness_rate: 0,
          category_completion: null,
          admin_read_at: (p as any)?.admin_read_at || null,
          evaluation: evaluationLoadError
            ? null
            : (evaluationSummaries[p.id] ?? toProductListingEvaluationSummary(p.id, null)),
        };
      }
    })
  );

  return (
    <AdminProductsList
      initialProducts={resolvedProducts}
      evaluationLoadError={evaluationLoadError}
      canBulkImport={canBulkImport}
    />
  );
}
