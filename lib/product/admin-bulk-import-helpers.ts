import type { BulkNormalizedProductPayload } from "@/lib/product/bulk-import-types";

export function isAdminBulkImportAuthorized(input: {
  isSuperAdmin: boolean;
  baseRole: string;
  roles: string[];
}): boolean {
  if (input.isSuperAdmin) return true;
  const isExecutiveOnly =
    (input.roles.length > 0 && input.roles.every((r) => r === "executive_viewer")) ||
    input.baseRole === "executive_viewer";
  return !isExecutiveOnly;
}

export function buildAdminProductInsertRow(
  companyId: string,
  payload: BulkNormalizedProductPayload
) {
  return {
    company_id: companyId,
    brand_id: payload.brand_id,
    name: payload.name,
    name_en: payload.name_en,
    manufacture_sku: payload.manufacture_sku,
    category: payload.category,
    category_code: payload.category_code,
    volume: payload.volume,
    origin: payload.origin, // Null if blank — never auto-assigned to South Korea
    lead_time: payload.lead_time,
    color: payload.color,
    color_map: payload.color_map,
    description: payload.description,
    bullet_points: payload.bullet_points,
    how_to_use: payload.how_to_use,
    ingredients_text: payload.ingredients_text,
    parent_sku: payload.parent_sku,
    child_sku: payload.child_sku,
    upc: payload.upc,
    ean: payload.ean,
    selling_online: payload.selling_online,
    selling_offline: payload.selling_offline,
    sales_link_1: payload.sales_link_1,
    sales_link_2: payload.sales_link_2,
    price_krw_retail: payload.price_krw_retail,
    price_krw_wholesale: payload.price_krw_wholesale,
    estimated_retail_price: payload.estimated_retail_price,
    price_usd_fob: payload.price_usd_fob,
    item_width: payload.item_width,
    item_depth: payload.item_depth,
    item_height: payload.item_height,
    item_weight: payload.item_weight,
    package_width: payload.package_width,
    package_depth: payload.package_depth,
    package_height: payload.package_height,
    package_weight: payload.package_weight,
    carton_pack_qty: payload.carton_pack_qty,
    carton_width: payload.carton_width,
    carton_depth: payload.carton_depth,
    carton_height: payload.carton_height,
    carton_weight: payload.carton_weight,
    carton_cbm: payload.carton_cbm,
    palette_carton_qty: payload.palette_carton_qty,
    palette_width: payload.palette_width,
    palette_depth: payload.palette_depth,
    palette_height: payload.palette_height,
    palette_weight: payload.palette_weight,
    // Strict Draft & Retailer Hub non-exposure safeguards (identical to Portal policy)
    status: "registered" as const,
    selection_status: "UNREVIEWED",
    sales_status: "PREPARING",
    trading_status: "inactive",
    retailer_visibility: "hidden",
  };
}
