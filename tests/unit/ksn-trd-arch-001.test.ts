import { describe, it, expect } from "vitest";
import {
  PROTECTED_TRADING_SKUS,
  evaluateArchiveEligibility,
  filterTradingProductsList,
  isOpenInboundShipment,
  isOpenPurchaseOrder,
  isOpenReceiving,
  isOpenRetailerOrder,
  matchProtectedTradingSku,
  paginateItems,
  type TradingArchiveDependencies,
  type TradingArchiveProductSnapshot,
  type TradingListFilterableItem,
} from "@/lib/product/trading-archive";
import {
  evaluateHubVisibility,
  evaluateVisibilityEligibility,
} from "@/lib/product/hub-visibility";

const EMPTY_DEPS: TradingArchiveDependencies = {
  qtyOnHand: 0,
  qtyHold: 0,
  qtyDamaged: 0,
  openPurchaseOrders: [],
  openInboundShipments: [],
  openReceivings: [],
  openRetailerOrders: [],
};

function makeProduct(
  overrides: Partial<TradingArchiveProductSnapshot> = {}
): TradingArchiveProductSnapshot {
  return {
    id: "prod-1",
    name: "Sample Product",
    letusto_sku: "TEST-SKU-001",
    manufacture_sku: "MFG-001",
    trading_status: "historical",
    retailer_visibility: "hidden",
    trading_archived_at: null,
    trading_archive_version: 1,
    ...overrides,
  };
}

describe("KSN-TRD-ARCH-001 Trading Product Archive and Restore", () => {
  it("strictly blocks protected SKUs CABW-001 and DR120-SB-001", () => {
    expect([...PROTECTED_TRADING_SKUS]).toEqual(["CABW-001", "DR120-SB-001"]);

    expect(matchProtectedTradingSku({ letusto_sku: "cabw-001" })).toBe("CABW-001");
    expect(matchProtectedTradingSku({ manufacture_sku: "DR120-SB-001" })).toBe("DR120-SB-001");
    expect(matchProtectedTradingSku({ override_letusto_sku: " CABW-001 " })).toBe("CABW-001");
    expect(matchProtectedTradingSku({ letusto_sku: "CABW-001-OTHER" })).toBeNull();

    const cabwEval = evaluateArchiveEligibility(
      makeProduct({ id: "cabw-id", letusto_sku: "CABW-001" }),
      EMPTY_DEPS
    );
    expect(cabwEval.eligible).toBe(false);
    expect(cabwEval.isProtected).toBe(true);
    expect(cabwEval.blockers.some((b) => b.code === "PROTECTED_SKU")).toBe(true);

    const dr120Eval = evaluateArchiveEligibility(
      makeProduct({ id: "dr120-id", manufacture_sku: "DR120-SB-001" }),
      EMPTY_DEPS
    );
    expect(dr120Eval.eligible).toBe(false);
    expect(dr120Eval.isProtected).toBe(true);
    expect(dr120Eval.blockers.some((b) => b.code === "PROTECTED_SKU")).toBe(true);
  });

  it("blocks inventory, open PO, open shipment, open receiving, and open retailer order", () => {
    const clean = evaluateArchiveEligibility(makeProduct(), EMPTY_DEPS);
    expect(clean.eligible).toBe(true);
    expect(clean.blockers).toHaveLength(0);

    const withInv = evaluateArchiveEligibility(makeProduct(), {
      ...EMPTY_DEPS,
      qtyOnHand: 10,
      qtyHold: 2,
      qtyDamaged: 1,
    });
    expect(withInv.eligible).toBe(false);
    expect(withInv.blockers.map((b) => b.code)).toEqual([
      "INVENTORY_ON_HAND",
      "INVENTORY_HOLD",
      "INVENTORY_DAMAGED",
    ]);

    const withTx = evaluateArchiveEligibility(makeProduct(), {
      ...EMPTY_DEPS,
      openPurchaseOrders: [
        { id: "po1", poNumber: "PO-001", poStatus: "SENT", fulfillmentStatus: "IN_PRODUCTION" },
      ],
      openInboundShipments: [
        { id: "sh1", shipmentNumber: "SHP-001", status: "IN_TRANSIT", remainingQty: 50 },
      ],
      openReceivings: [{ id: "rc1", receivingNumber: "RCV-001", status: "DRAFT" }],
      openRetailerOrders: [
        { id: "ord1", orderNumber: "ORD-001", orderStatus: "PROCESSING", paymentStatus: "PAID" },
      ],
    });
    expect(withTx.eligible).toBe(false);
    expect(withTx.blockers.map((b) => b.code)).toEqual([
      "OPEN_PURCHASE_ORDER",
      "OPEN_INBOUND_SHIPMENT",
      "OPEN_RECEIVING",
      "OPEN_RETAILER_ORDER",
    ]);

    const alreadyArchived = evaluateArchiveEligibility(
      makeProduct({ trading_archived_at: "2026-12-22T00:00:00.000Z" }),
      EMPTY_DEPS
    );
    expect(alreadyArchived.eligible).toBe(false);
    expect(alreadyArchived.blockers.some((b) => b.code === "ALREADY_ARCHIVED")).toBe(true);
  });

  it("distinguishes open vs closed transaction statuses accurately", () => {
    expect(isOpenPurchaseOrder("SENT", "IN_PRODUCTION")).toBe(true);
    expect(isOpenPurchaseOrder("SENT", "COMPLETED")).toBe(false);
    expect(isOpenPurchaseOrder("CANCELLED", "PENDING")).toBe(false);

    expect(isOpenInboundShipment("IN_TRANSIT", 10)).toBe(true);
    expect(isOpenInboundShipment("RECEIVED", 5)).toBe(true);
    expect(isOpenInboundShipment("RECEIVED", 0)).toBe(false);
    expect(isOpenInboundShipment("COMPLETED", 0)).toBe(false);
    expect(isOpenInboundShipment("CANCELLED", 10)).toBe(false);

    expect(isOpenReceiving("DRAFT")).toBe(true);
    expect(isOpenReceiving("FINALIZED")).toBe(false);
    expect(isOpenReceiving("CANCELLED")).toBe(false);

    expect(isOpenRetailerOrder("PENDING")).toBe(true);
    expect(isOpenRetailerOrder("PROCESSING")).toBe(true);
    expect(isOpenRetailerOrder("DELIVERED")).toBe(false);
    expect(isOpenRetailerOrder("COMPLETED")).toBe(false);
    expect(isOpenRetailerOrder("CANCELLED")).toBe(false);
  });

  it("excludes archived products from Hub visibility & new orders, and does not auto-publish on restore", () => {
    const basePublishableProduct = {
      id: "p-live",
      name: "Valid Active Cream",
      manufacture_sku: "VAC-001",
      selection_status: "SELECTED",
      trading_status: "active",
      retailer_visibility: "visible",
      trading_wholesale_price: 12,
      estimated_retail_price: 28,
      carton_pack_qty: 10,
      trading_archived_at: null,
    };

    const liveVis = evaluateHubVisibility(basePublishableProduct, 50);
    expect(liveVis.effectiveVisibility).toBe("PUBLISHED");
    expect(liveVis.isOrderable).toBe(true);
    expect(evaluateVisibilityEligibility(basePublishableProduct).isEligible).toBe(true);

    const archivedProduct = {
      ...basePublishableProduct,
      trading_archived_at: "2026-12-22T12:00:00.000Z",
    };
    const archVis = evaluateHubVisibility(archivedProduct, 50);
    expect(archVis.effectiveVisibility).toBe("HIDDEN");
    expect(archVis.isOrderable).toBe(false);
    expect(archVis.orderabilityStatus).toBe("NOT_ORDERABLE");
    expect(evaluateVisibilityEligibility(archivedProduct).isEligible).toBe(false);

    const restoredProduct = {
      ...basePublishableProduct,
      trading_archived_at: null,
      retailer_visibility: "hidden",
    };
    const restoredVis = evaluateHubVisibility(restoredProduct, 50);
    expect(restoredVis.effectiveVisibility).toBe("HIDDEN");
    expect(restoredVis.isOrderable).toBe(false);
  });

  it("excludes archived products from default list, isolates them in Archived view, and paginates accurately", () => {
    const rows: TradingListFilterableItem[] = Array.from({ length: 30 }, (_, idx) => ({
      id: `p-${idx + 1}`,
      name: `Product ${idx + 1}`,
      display_name: `Product ${idx + 1}`,
      manufacture_sku: `MFG-${idx + 1}`,
      display_manufacture_sku: `MFG-${idx + 1}`,
      letusto_sku: `KS-${idx + 1}`,
      upc: null,
      category: "Skincare",
      brand_id: "b1",
      company_id: "c1",
      companyName: "Comp A",
      brandName: "Brand A",
      trading_status: idx < 5 ? "active" : "historical",
      retailer_visibility: "hidden",
      trading_archived_at: idx >= 27 ? "2026-12-22T00:00:00.000Z" : null,
      qty_available: idx < 2 ? 100 : 0,
      wholesalePrice: 10,
      retailPrice: 25,
      moq: 10,
      retailerMarginStatus: "normal",
    }));

    const baseFilters = {
      searchTerm: "",
      selectedCategory: "all",
      selectedCompanyId: "all",
      selectedBrandId: "all",
      selectedTradingStatus: "all",
      selectedVisibility: "all",
      quickFilter: "all",
    };

    const defaultList = filterTradingProductsList(rows, {
      ...baseFilters,
      archiveView: "active_list",
    });
    expect(defaultList).toHaveLength(27);
    expect(defaultList.every((p) => !p.trading_archived_at)).toBe(true);

    const archivedList = filterTradingProductsList(rows, {
      ...baseFilters,
      archiveView: "archived",
    });
    expect(archivedList).toHaveLength(3);
    expect(archivedList.every((p) => Boolean(p.trading_archived_at))).toBe(true);

    const page1 = paginateItems(defaultList, 1, 25);
    expect(page1.totalPages).toBe(2);
    expect(page1.items).toHaveLength(25);
    expect(page1.startIndex).toBe(1);
    expect(page1.endIndex).toBe(25);

    const page2 = paginateItems(defaultList, 2, 25);
    expect(page2.items).toHaveLength(2);
    expect(page2.startIndex).toBe(26);
    expect(page2.endIndex).toBe(27);
  });
});
