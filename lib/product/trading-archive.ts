export const PROTECTED_TRADING_SKUS = ["CABW-001", "DR120-SB-001"] as const;

export type TradingArchiveBlockerCode =
  | "PROTECTED_SKU"
  | "ALREADY_ARCHIVED"
  | "NOT_ARCHIVED"
  | "INVENTORY_ON_HAND"
  | "INVENTORY_HOLD"
  | "INVENTORY_DAMAGED"
  | "OPEN_PURCHASE_ORDER"
  | "OPEN_INBOUND_SHIPMENT"
  | "OPEN_RECEIVING"
  | "OPEN_RETAILER_ORDER";

export interface TradingArchiveBlocker {
  code: TradingArchiveBlockerCode;
  label: string;
  detail: string;
}

export interface TradingArchiveProductSnapshot {
  id: string;
  name: string;
  letusto_sku?: string | null;
  manufacture_sku?: string | null;
  override_letusto_sku?: string | null;
  override_manufacture_sku?: string | null;
  trading_status: string;
  retailer_visibility: string;
  trading_archived_at?: string | null;
  trading_archive_version?: number | null;
}

export interface TradingArchiveDependencies {
  qtyOnHand: number;
  qtyHold: number;
  qtyDamaged: number;
  openPurchaseOrders: Array<{ id: string; poNumber: string; poStatus: string; fulfillmentStatus: string }>;
  openInboundShipments: Array<{ id: string; shipmentNumber: string; status: string; remainingQty: number }>;
  openReceivings: Array<{ id: string; receivingNumber: string; status: string }>;
  openRetailerOrders: Array<{ id: string; orderNumber: string; orderStatus: string; paymentStatus: string }>;
}

export interface TradingArchivePreflightItem {
  id: string;
  name: string;
  letustoSku: string | null;
  manufactureSku: string | null;
  tradingStatus: string;
  retailerVisibility: string;
  isProtected: boolean;
  isArchived: boolean;
  archiveVersion: number;
  eligible: boolean;
  blockers: TradingArchiveBlocker[];
  dependencySummary: {
    qtyOnHand: number;
    qtyHold: number;
    qtyDamaged: number;
    openPoCount: number;
    openShipmentCount: number;
    openReceivingCount: number;
    openOrderCount: number;
  };
}

export function normalizeSkuValue(value: string | null | undefined): string {
  return String(value ?? "").trim().toUpperCase();
}

/**
 * Checks whether a product matches any protected SKU (exact match across
 * effective/raw Letusto SKU and Brand/Manufacture SKU).
 */
export function matchProtectedTradingSku(
  product: Pick<
    TradingArchiveProductSnapshot,
    "letusto_sku" | "manufacture_sku" | "override_letusto_sku" | "override_manufacture_sku"
  >,
  protectedSkus: readonly string[] = PROTECTED_TRADING_SKUS
): string | null {
  const candidates = [
    product.override_letusto_sku,
    product.letusto_sku,
    product.override_manufacture_sku,
    product.manufacture_sku,
  ]
    .map(normalizeSkuValue)
    .filter(Boolean);

  for (const sku of protectedSkus) {
    const target = normalizeSkuValue(sku);
    if (target && candidates.includes(target)) {
      return sku;
    }
  }
  return null;
}

export function isOpenPurchaseOrder(poStatus?: string | null, fulfillmentStatus?: string | null): boolean {
  const ps = String(poStatus ?? "").trim().toUpperCase();
  const fs = String(fulfillmentStatus ?? "").trim().toUpperCase();
  if (ps === "CANCELLED" || ps === "CLOSED") return false;
  if (fs === "COMPLETED") return false;
  return true;
}

export function isOpenInboundShipment(status?: string | null, remainingQty: number = 0): boolean {
  const st = String(status ?? "").trim().toUpperCase();
  if (st === "CANCELLED" || st === "COMPLETED") return false;
  if (st === "RECEIVED" && remainingQty <= 0) return false;
  return true;
}

export function isOpenReceiving(status?: string | null): boolean {
  const st = String(status ?? "").trim().toUpperCase();
  return st !== "CANCELLED" && st !== "FINALIZED" && st !== "COMPLETED";
}

export function isOpenRetailerOrder(orderStatus?: string | null): boolean {
  const st = String(orderStatus ?? "").trim().toUpperCase();
  return !["DELIVERED", "COMPLETED", "CANCELLED", "REFUNDED", "REJECTED"].includes(st);
}

/**
 * Authoritative pure evaluator for Trading Product archive eligibility.
 * Checks protected SKUs, already-archived state, inventory balances,
 * open purchase orders, open inbound shipments, open receivings, and open retailer orders.
 */
export function evaluateArchiveEligibility(
  product: TradingArchiveProductSnapshot,
  deps: TradingArchiveDependencies,
  options?: { protectedSkus?: readonly string[] }
): TradingArchivePreflightItem {
  const protectedSkus = options?.protectedSkus ?? PROTECTED_TRADING_SKUS;
  const matchedProtectedSku = matchProtectedTradingSku(product, protectedSkus);
  const isProtected = matchedProtectedSku !== null;
  const isArchived = Boolean(product.trading_archived_at);

  const blockers: TradingArchiveBlocker[] = [];

  if (isProtected) {
    blockers.push({
      code: "PROTECTED_SKU",
      label: "보호 대상 SKU",
      detail: `보존 지정 SKU(${matchedProtectedSku})는 보관할 수 없습니다.`,
    });
  }

  if (isArchived) {
    blockers.push({
      code: "ALREADY_ARCHIVED",
      label: "이미 보관됨",
      detail: "이미 보관(Archived) 상태인 제품입니다.",
    });
  }

  if (deps.qtyOnHand > 0) {
    blockers.push({
      code: "INVENTORY_ON_HAND",
      label: "가용/보유 재고 존재",
      detail: `보유 재고 ${deps.qtyOnHand} EA가 남아 있습니다.`,
    });
  }

  if (deps.qtyHold > 0) {
    blockers.push({
      code: "INVENTORY_HOLD",
      label: "보류 재고 존재",
      detail: `보류(Hold) 재고 ${deps.qtyHold} EA가 남아 있습니다.`,
    });
  }

  if (deps.qtyDamaged > 0) {
    blockers.push({
      code: "INVENTORY_DAMAGED",
      label: "파손 재고 존재",
      detail: `파손(Damaged) 재고 ${deps.qtyDamaged} EA가 남아 있습니다.`,
    });
  }

  if (deps.openPurchaseOrders.length > 0) {
    const refs = deps.openPurchaseOrders
      .slice(0, 3)
      .map((po) => `${po.poNumber}(${po.poStatus}/${po.fulfillmentStatus})`)
      .join(", ");
    const suffix = deps.openPurchaseOrders.length > 3 ? ` 외 ${deps.openPurchaseOrders.length - 3}건` : "";
    blockers.push({
      code: "OPEN_PURCHASE_ORDER",
      label: "진행 중 발주서(PO)",
      detail: `미완료 발주서 ${deps.openPurchaseOrders.length}건: ${refs}${suffix}`,
    });
  }

  if (deps.openInboundShipments.length > 0) {
    const refs = deps.openInboundShipments
      .slice(0, 3)
      .map((s) => `${s.shipmentNumber}(${s.status})`)
      .join(", ");
    const suffix = deps.openInboundShipments.length > 3 ? ` 외 ${deps.openInboundShipments.length - 3}건` : "";
    blockers.push({
      code: "OPEN_INBOUND_SHIPMENT",
      label: "진행 중 입고 선적(Shipment)",
      detail: `미완료 선적 ${deps.openInboundShipments.length}건: ${refs}${suffix}`,
    });
  }

  if (deps.openReceivings.length > 0) {
    const refs = deps.openReceivings
      .slice(0, 3)
      .map((r) => `${r.receivingNumber}(${r.status})`)
      .join(", ");
    const suffix = deps.openReceivings.length > 3 ? ` 외 ${deps.openReceivings.length - 3}건` : "";
    blockers.push({
      code: "OPEN_RECEIVING",
      label: "진행 중 입고 검수(Receiving)",
      detail: `미확정 입고 ${deps.openReceivings.length}건: ${refs}${suffix}`,
    });
  }

  if (deps.openRetailerOrders.length > 0) {
    const refs = deps.openRetailerOrders
      .slice(0, 3)
      .map((o) => `${o.orderNumber}(${o.orderStatus})`)
      .join(", ");
    const suffix = deps.openRetailerOrders.length > 3 ? ` 외 ${deps.openRetailerOrders.length - 3}건` : "";
    blockers.push({
      code: "OPEN_RETAILER_ORDER",
      label: "진행 중 리테일러 주문",
      detail: `미완료 주문 ${deps.openRetailerOrders.length}건: ${refs}${suffix}`,
    });
  }

  return {
    id: product.id,
    name: product.name,
    letustoSku: product.override_letusto_sku || product.letusto_sku || null,
    manufactureSku: product.override_manufacture_sku || product.manufacture_sku || null,
    tradingStatus: product.trading_status,
    retailerVisibility: product.retailer_visibility,
    isProtected,
    isArchived,
    archiveVersion: Number(product.trading_archive_version ?? 1),
    eligible: blockers.length === 0,
    blockers,
    dependencySummary: {
      qtyOnHand: deps.qtyOnHand,
      qtyHold: deps.qtyHold,
      qtyDamaged: deps.qtyDamaged,
      openPoCount: deps.openPurchaseOrders.length,
      openShipmentCount: deps.openInboundShipments.length,
      openReceivingCount: deps.openReceivings.length,
      openOrderCount: deps.openRetailerOrders.length,
    },
  };
}

export type TradingArchiveViewMode = "active_list" | "archived";

export interface TradingListFilterState {
  archiveView: TradingArchiveViewMode;
  searchTerm: string;
  selectedCategory: string;
  selectedCompanyId: string;
  selectedBrandId: string;
  selectedTradingStatus: string;
  selectedVisibility: string;
  quickFilter: string;
}

export interface TradingListFilterableItem {
  id: string;
  name: string;
  display_name: string;
  manufacture_sku: string;
  display_manufacture_sku: string | null;
  letusto_sku: string | null;
  upc: string | null;
  category: string;
  brand_id: string;
  company_id: string;
  companyName: string;
  brandName: string;
  trading_status: string;
  retailer_visibility: string;
  trading_archived_at?: string | null;
  qty_available: number;
  wholesalePrice: number | null;
  retailPrice: number | null;
  moq: number;
  retailerMarginStatus: string;
}

export function filterTradingProductsList<T extends TradingListFilterableItem>(
  products: T[],
  filters: TradingListFilterState
): T[] {
  const s = filters.searchTerm.toLowerCase().trim();

  return products.filter((p) => {
    const isArchived = Boolean(p.trading_archived_at);
    if (filters.archiveView === "active_list" && isArchived) return false;
    if (filters.archiveView === "archived" && !isArchived) return false;

    const matchesSearch =
      !s ||
      p.display_name.toLowerCase().includes(s) ||
      p.name.toLowerCase().includes(s) ||
      (p.letusto_sku || "").toLowerCase().includes(s) ||
      (p.display_manufacture_sku || p.manufacture_sku || "").toLowerCase().includes(s) ||
      (p.upc || "").toLowerCase().includes(s) ||
      p.companyName.toLowerCase().includes(s) ||
      p.brandName.toLowerCase().includes(s);

    const matchesCategory = filters.selectedCategory === "all" || p.category === filters.selectedCategory;
    const matchesCompany = filters.selectedCompanyId === "all" || p.company_id === filters.selectedCompanyId;
    const matchesBrand = filters.selectedBrandId === "all" || p.brand_id === filters.selectedBrandId;
    const matchesTradingStatus =
      filters.selectedTradingStatus === "all" || p.trading_status === filters.selectedTradingStatus;
    const matchesVisibility =
      filters.selectedVisibility === "all" || p.retailer_visibility === filters.selectedVisibility;

    let matchesQuick = true;
    if (filters.quickFilter === "active") matchesQuick = p.trading_status === "active";
    else if (filters.quickFilter === "inactive") matchesQuick = p.trading_status === "inactive";
    else if (filters.quickFilter === "historical") matchesQuick = p.trading_status === "historical";
    else if (filters.quickFilter === "visible") matchesQuick = p.retailer_visibility === "visible";
    else if (filters.quickFilter === "hidden") matchesQuick = p.retailer_visibility === "hidden";
    else if (filters.quickFilter === "in_stock") matchesQuick = p.qty_available > 0;
    else if (filters.quickFilter === "out_of_stock") matchesQuick = p.qty_available <= 0;
    else if (filters.quickFilter === "missing_wholesale") matchesQuick = !p.wholesalePrice || p.wholesalePrice <= 0;
    else if (filters.quickFilter === "missing_retail") matchesQuick = !p.retailPrice || p.retailPrice <= 0;
    else if (filters.quickFilter === "missing_moq") matchesQuick = p.moq <= 0;
    else if (filters.quickFilter === "margin_warning") matchesQuick = p.retailerMarginStatus === "warning";

    return (
      matchesSearch &&
      matchesCategory &&
      matchesCompany &&
      matchesBrand &&
      matchesTradingStatus &&
      matchesVisibility &&
      matchesQuick
    );
  });
}

export function paginateItems<T>(
  items: T[],
  page: number,
  pageSize: number
): {
  items: T[];
  totalItems: number;
  totalPages: number;
  currentPage: number;
  startIndex: number;
  endIndex: number;
} {
  const safePageSize = Math.max(1, pageSize);
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / safePageSize));
  const currentPage = Math.min(Math.max(1, page), totalPages);
  const start = (currentPage - 1) * safePageSize;
  const sliced = items.slice(start, start + safePageSize);
  return {
    items: sliced,
    totalItems,
    totalPages,
    currentPage,
    startIndex: totalItems === 0 ? 0 : start + 1,
    endIndex: totalItems === 0 ? 0 : start + sliced.length,
  };
}
