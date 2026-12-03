import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { verifyAdminSession } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { getSignedFileUrl } from "@/lib/files/storage";
import { ProductOverrideTabs } from "@/components/admin/product-override-tabs";
import type { Product, ProductVideo } from "@/lib/product/types";
import { adminGetProductCuration, getProductChangeHistory } from "@/lib/product/admin-actions";
import { adminGetProductEvaluation } from "@/lib/evaluation/actions";
import { getProductCategoryCompletion } from "@/lib/product/attribute-completion";
import { markAdminItemAsRead } from "@/lib/notifications/admin-read-state";

export const metadata: Metadata = {
  title: "제품 오버라이드 관리 | K SELECT NETWORK 어드민",
};

export default async function AdminProductDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const session = await verifyAdminSession();
  const adminSupabase = createAdminClient();

  const { data: product } = await adminSupabase
    .from("products")
    .select(`
      id, name, name_en, category, volume, estimated_retail_price, ingredients_text, ingredients_file_path, ingredients_file_path_en, brand_id, company_id,
      description, how_to_use, bullet_points, color, color_map, origin, lead_time,
      parent_sku, child_sku, manufacture_sku, letusto_sku, upc, ean,
      price_krw_retail, price_krw_wholesale, price_usd_fob, price_additional_info,
      item_width, item_depth, item_height, item_weight,
      package_width, package_depth, package_height, package_weight,
      carton_pack_qty, carton_width, carton_depth, carton_height, carton_weight, carton_cbm,
      palette_carton_qty, palette_width, palette_depth, palette_height, palette_weight,
      container_20ft_qty, container_20ft_weight, container_20ft_cbm,
      container_40fthc_qty, container_40fthc_weight, container_40fthc_cbm,
      selection_status, sales_status, trading_status, category_code, status, created_at, updated_at, admin_read_at
    `)
    .eq("id", id)
    .maybeSingle();

  if (!product) {
    notFound();
  }

  // Mark product as read for admin notification system
  if (!(product as any).admin_read_at) {
    await markAdminItemAsRead("product", product.id, session.userId);
  }

  const { data: brand } = await adminSupabase
    .from("brands")
    .select("name")
    .eq("id", product.brand_id)
    .maybeSingle();

  const { data: brands } = await adminSupabase
    .from("brands")
    .select("id, name")
    .eq("company_id", product.company_id)
    .order("name", { ascending: true });

  const { data: company } = await adminSupabase
    .from("companies")
    .select("name")
    .eq("id", product.company_id)
    .maybeSingle();

  // Fetch active curators (staff members)
  const { data: curators } = await adminSupabase
    .from("staff_members")
    .select("id, name, email")
    .eq("status", "active")
    .order("name", { ascending: true });

  const { data: images } = await adminSupabase
    .from("product_images")
    .select("id, storage_path")
    .eq("product_id", id)
    .order("position", { ascending: true });

  const { data: videos } = await adminSupabase
    .from("product_videos")
    .select("id, storage_path, video_url, position")
    .eq("product_id", id)
    .order("position", { ascending: true });

  const { data: certificates } = await adminSupabase
    .from("product_certificates")
    .select("id, certificate_type, storage_path, original_filename, version")
    .eq("product_id", id)
    .eq("is_current", true)
    .order("created_at", { ascending: true });

  const imageRows = images ?? [];
  const imageUrls = await Promise.all(
    imageRows.map((img) => getSignedFileUrl(img.storage_path))
  );

  const videoRows = (videos ?? []) as ProductVideo[];
  const videoUrls = await Promise.all(
    videoRows.map(async (v) => {
      if (v.storage_path) {
        try {
          return await getSignedFileUrl(v.storage_path);
        } catch {
          return null;
        }
      }
      return v.video_url || null;
    })
  );

  const certificateRows = certificates ?? [];
  const certificateUrls = await Promise.all(
    certificateRows.map((cert) => getSignedFileUrl(cert.storage_path))
  );

  let ingredientsFileUrl: string | null = null;
  if (product.ingredients_file_path) {
    try {
      ingredientsFileUrl = await getSignedFileUrl(product.ingredients_file_path);
    } catch {
      // Ignore
    }
  }

  let ingredientsFileUrlEn: string | null = null;
  if (product.ingredients_file_path_en) {
    try {
      ingredientsFileUrlEn = await getSignedFileUrl(product.ingredients_file_path_en);
    } catch {
      // Ignore
    }
  }

  // Fetch Category & Attribute Completion status (Single Source of Truth)
  const categoryCompletion = await getProductCategoryCompletion(product.id, product.category_code);
  const hasMissingRequiredAttributes = !categoryCompletion.requiredAttributesComplete;

  const { curation, matrix } = await adminGetProductCuration(product.id);

  // Fetch product's mapped suppliers
  const { data: mappedSupplierRows } = await adminSupabase
    .from("product_suppliers")
    .select("supplier_id")
    .eq("product_id", id);
  const mappedSupplierIds = (mappedSupplierRows ?? []).map((r) => r.supplier_id);

  // Fetch all active suppliers to select from
  const { data: roles } = await adminSupabase
    .from("company_roles")
    .select("company_id")
    .eq("role", "Supplier");
  const activeSupplierIds = (roles ?? []).map((r) => r.company_id);

  let activeSuppliers: any[] = [];
  if (activeSupplierIds.length > 0) {
    const { data: dbActiveSuppliers } = await adminSupabase
      .from("companies")
      .select("id, name")
      .in("id", activeSupplierIds)
      .order("name", { ascending: true });
    activeSuppliers = dbActiveSuppliers ?? [];
  }

  // Fetch assortment profiles for matrix name mappings
  const { data: apProfiles } = await adminSupabase
    .from("assortment_profiles")
    .select("id, display_program, code, name, description, is_active")
    .order("code", { ascending: true });

  // Fetch active display programs for matrix columns
  const { data: displayPrograms } = await adminSupabase
    .from("display_programs")
    .select("code, name, description, min_sku, max_sku, is_active")
    .eq("is_active", true);

  // Fetch change history audit logs
  const changeLogs = await getProductChangeHistory(id);

  // KSN-EVAL-003 / KSN-EVAL-005: Fetch Product Evaluation & read-only Compliance reference
  //   with defensive try/catch so Product Detail remains accessible on unexpected DB errors.
  let initialEvaluationData = null;
  let initialEvaluationError: { errorCode: import("@/lib/evaluation/types").EvaluationErrorCode; error: string } | null = null;
  try {
    const evaluationResult = await adminGetProductEvaluation(id);
    if (evaluationResult.ok) {
      initialEvaluationData = evaluationResult.data;
    } else {
      console.error(
        "[KSN-EVAL] Admin product detail evaluation load error:",
        id,
        evaluationResult.errorCode,
        evaluationResult.error
      );
      initialEvaluationError = {
        errorCode: evaluationResult.errorCode,
        error: evaluationResult.error,
      };
    }
  } catch (err) {
    console.error("[KSN-EVAL] Admin product detail evaluation unexpected error:", id, err);
    initialEvaluationError = {
      errorCode: "DATABASE_ERROR",
      error: "상품 평가 데이터를 불러오는 중 오류가 발생했습니다.",
    };
  }

  return (
    <ProductOverrideTabs
      product={product as unknown as Product}
      brandName={brand?.name ?? "(미확인 브랜드)"}
      brands={brands ?? []}
      companyName={company?.name ?? "(미확인 회사)"}
      imageRows={imageRows}
      imageUrls={imageUrls}
      videoRows={videoRows}
      videoUrls={videoUrls}
      certificateRows={certificateRows}
      certificateUrls={certificateUrls}
      ingredientsFileUrl={ingredientsFileUrl}
      ingredientsFileUrlEn={ingredientsFileUrlEn}
      curation={curation}
      matrix={matrix}
      curators={curators ?? []}
      apProfiles={apProfiles ?? []}
      displayPrograms={displayPrograms ?? []}
      hasMissingRequiredAttributes={hasMissingRequiredAttributes}
      initialCategoryCompletion={categoryCompletion}
      activeSuppliers={activeSuppliers}
      mappedSupplierIds={mappedSupplierIds}
      changeLogs={changeLogs}
      initialEvaluationData={initialEvaluationData}
      initialEvaluationError={initialEvaluationError}
    />
  );
}
