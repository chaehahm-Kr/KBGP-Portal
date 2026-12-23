/**
 * KSN-LANDED-COST-V1 (R2) — Canonical Product Logistics Resolver
 * Single source of truth for effective logistics fields across Catalog, Pricing Simulator, and Trading Operations.
 * Precedence: products.price_additional_info.admin_overrides[field] ?? products[field]
 * Never creates duplicate logistics records.
 */

import { computeCartonCbmFromDimensions } from "./logistics-validator";
import type { ProductLogisticsInput } from "./types";

export interface RawProductLogisticsRow {
  id?: string;
  item_width?: number | string | null;
  item_depth?: number | string | null;
  item_height?: number | string | null;
  item_weight?: number | string | null;
  package_width?: number | string | null;
  package_depth?: number | string | null;
  package_height?: number | string | null;
  package_weight?: number | string | null;
  carton_pack_qty?: number | string | null;
  carton_width?: number | string | null;
  carton_depth?: number | string | null;
  carton_height?: number | string | null;
  carton_weight?: number | string | null;
  carton_cbm?: number | string | null;
  price_additional_info?: Record<string, any> | null;
  updated_at?: string | null;
}

export interface CanonicalLogisticsSnapshot {
  productId: string | null;
  updatedAt: string | null;
  /** Effective logistics inputs ready for calculateOceanFclLandedCost / validateProductLogistics */
  effective: ProductLogisticsInput & {
    itemWidthMm: number | null;
    itemDepthMm: number | null;
    itemHeightMm: number | null;
    itemWeightG: number | null;
    derivedCartonCbm: number | null;
  };
  /** Master DB column values (before admin overrides) */
  master: {
    packageWeightG: number | null;
    cartonPackQty: number | null;
    cartonWidthCm: number | null;
    cartonDepthCm: number | null;
    cartonHeightCm: number | null;
    cartonWeightKg: number | null;
    cartonCbm: number | null;
  };
  /** Admin override values stored in price_additional_info.admin_overrides */
  overrides: {
    packageWeightG: number | null;
    cartonPackQty: number | null;
    cartonWidthCm: number | null;
    cartonDepthCm: number | null;
    cartonHeightCm: number | null;
    cartonWeightKg: number | null;
    cartonCbm: number | null;
  };
  /** Source per key field: 'ADMIN_OVERRIDE' | 'PRODUCT_MASTER' | 'MISSING' */
  sources: Record<
    "packageWeightG" | "cartonPackQty" | "cartonWidthCm" | "cartonDepthCm" | "cartonHeightCm" | "cartonWeightKg" | "cartonCbm",
    "ADMIN_OVERRIDE" | "PRODUCT_MASTER" | "MISSING"
  >;
}

function parseFiniteNum(val: unknown): number | null {
  if (val === null || val === undefined || val === "") return null;
  const n = typeof val === "number" ? val : Number(String(val).trim());
  return Number.isFinite(n) ? n : null;
}

function resolveField(
  ovVal: unknown,
  masterVal: unknown
): { value: number | null; source: "ADMIN_OVERRIDE" | "PRODUCT_MASTER" | "MISSING" } {
  const ov = parseFiniteNum(ovVal);
  if (ov !== null) return { value: ov, source: "ADMIN_OVERRIDE" };
  const m = parseFiniteNum(masterVal);
  if (m !== null) return { value: m, source: "PRODUCT_MASTER" };
  return { value: null, source: "MISSING" };
}

/**
 * Resolves canonical logistics data from a products row using authoritative admin_overrides ?? master precedence.
 * Always derives carton CBM directly from effective dimensions (W * D * H / 1,000,000) without fabricating values.
 */
export function resolveCanonicalProductLogistics(
  row: RawProductLogisticsRow
): CanonicalLogisticsSnapshot {
  const ov = (row.price_additional_info?.admin_overrides as Record<string, any>) || {};

  const itemW = resolveField(ov.item_width, row.item_width);
  const itemD = resolveField(ov.item_depth, row.item_depth);
  const itemH = resolveField(ov.item_height, row.item_height);
  const itemWt = resolveField(ov.item_weight, row.item_weight);

  const pkgW = resolveField(ov.package_width, row.package_width);
  const pkgD = resolveField(ov.package_depth, row.package_depth);
  const pkgH = resolveField(ov.package_height, row.package_height);
  const pkgWt = resolveField(ov.package_weight, row.package_weight);

  const cQty = resolveField(ov.carton_pack_qty, row.carton_pack_qty);
  const cW = resolveField(ov.carton_width, row.carton_width);
  const cD = resolveField(ov.carton_depth, row.carton_depth);
  const cH = resolveField(ov.carton_height, row.carton_height);
  const cWt = resolveField(ov.carton_weight, row.carton_weight);
  const cCbmStored = resolveField(ov.carton_cbm, row.carton_cbm);

  const derivedCartonCbm = computeCartonCbmFromDimensions(cW.value, cD.value, cH.value);

  return {
    productId: row.id || null,
    updatedAt: row.updated_at || null,
    effective: {
      itemWidthMm: itemW.value,
      itemDepthMm: itemD.value,
      itemHeightMm: itemH.value,
      itemWeightG: itemWt.value,
      packageWidthCm: pkgW.value,
      packageDepthCm: pkgD.value,
      packageHeightCm: pkgH.value,
      packageWeightG: pkgWt.value,
      cartonPackQty: cQty.value,
      cartonWidthCm: cW.value,
      cartonDepthCm: cD.value,
      cartonHeightCm: cH.value,
      cartonWeightKg: cWt.value,
      storedCartonCbm: cCbmStored.value,
      derivedCartonCbm,
    },
    master: {
      packageWeightG: parseFiniteNum(row.package_weight),
      cartonPackQty: parseFiniteNum(row.carton_pack_qty),
      cartonWidthCm: parseFiniteNum(row.carton_width),
      cartonDepthCm: parseFiniteNum(row.carton_depth),
      cartonHeightCm: parseFiniteNum(row.carton_height),
      cartonWeightKg: parseFiniteNum(row.carton_weight),
      cartonCbm: parseFiniteNum(row.carton_cbm),
    },
    overrides: {
      packageWeightG: parseFiniteNum(ov.package_weight),
      cartonPackQty: parseFiniteNum(ov.carton_pack_qty),
      cartonWidthCm: parseFiniteNum(ov.carton_width),
      cartonDepthCm: parseFiniteNum(ov.carton_depth),
      cartonHeightCm: parseFiniteNum(ov.carton_height),
      cartonWeightKg: parseFiniteNum(ov.carton_weight),
      cartonCbm: parseFiniteNum(ov.carton_cbm),
    },
    sources: {
      packageWeightG: pkgWt.source,
      cartonPackQty: cQty.source,
      cartonWidthCm: cW.source,
      cartonDepthCm: cD.source,
      cartonHeightCm: cH.source,
      cartonWeightKg: cWt.source,
      cartonCbm: cCbmStored.source,
    },
  };
}
