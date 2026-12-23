"use server";

import { randomUUID } from "crypto";
import { verifyAdminSession } from "@/lib/auth/dal";
import { createAdminClient } from "@/lib/supabase/admin";
import { revalidateAllProductPaths } from "@/lib/product/revalidate";
import { resolveProductName } from "@/lib/product/name-resolver";
import {
  evaluateArchiveEligibility,
  isOpenInboundShipment,
  isOpenPurchaseOrder,
  isOpenReceiving,
  isOpenRetailerOrder,
  type TradingArchiveDependencies,
  type TradingArchivePreflightItem,
} from "@/lib/product/trading-archive";

export interface PreflightTradingArchiveResult {
  success: boolean;
  error?: string;
  checkedAt?: string;
  eligible: TradingArchivePreflightItem[];
  blocked: TradingArchivePreflightItem[];
  notFoundIds: string[];
}

export interface ArchiveTradingProductResult {
  success: boolean;
  error?: string;
  conflict?: boolean;
  blockers?: TradingArchivePreflightItem["blockers"];
  archivedAt?: string;
  archiveVersion?: number;
}

export interface BulkArchiveTradingProductsResult {
  success: boolean;
  error?: string;
  batchId?: string;
  archivedIds: string[];
  blockedItems: TradingArchivePreflightItem[];
  conflictIds: string[];
  notFoundIds: string[];
  archivedAt?: string;
}

export interface RestoreTradingProductResult {
  success: boolean;
  error?: string;
  conflict?: boolean;
  archiveVersion?: number;
}

async function computePreflightForIds(
  supabase: ReturnType<typeof createAdminClient>,
  uniqueIds: string[]
): Promise<{
  eligible: TradingArchivePreflightItem[];
  blocked: TradingArchivePreflightItem[];
  notFoundIds: string[];
  productById: Map<string, any>;
}> {
  if (uniqueIds.length === 0) {
    return { eligible: [], blocked: [], notFoundIds: [], productById: new Map() };
  }

  const { data: products, error: prodErr } = await supabase
    .from("products")
    .select(
      "id, name, name_en, letusto_sku, manufacture_sku, selection_status, trading_status, retailer_visibility, price_additional_info, trading_archived_at, trading_archived_by, trading_archive_reason, trading_archive_version"
    )
    .in("id", uniqueIds);

  if (prodErr) {
    throw new Error(`제품 조회 실패: ${prodErr.message}`);
  }

  const foundProducts = products ?? [];
  const productById = new Map<string, any>(foundProducts.map((p: any) => [p.id, p]));
  const foundIds = foundProducts.map((p: any) => p.id);
  const notFoundIds = uniqueIds.filter((id) => !productById.has(id));

  if (foundIds.length === 0) {
    return { eligible: [], blocked: [], notFoundIds, productById };
  }

  const [
    { data: balances },
    { data: poLines },
    { data: shipLines },
    { data: recLines },
    { data: orderItems },
  ] = await Promise.all([
    supabase
      .from("inventory_balances")
      .select("product_id, qty_on_hand, qty_hold, qty_damaged")
      .in("product_id", foundIds),
    supabase
      .from("purchase_order_lines")
      .select("id, product_id, qty, purchase_orders(id, po_number, po_status, fulfillment_status)")
      .in("product_id", foundIds),
    supabase
      .from("inbound_shipment_lines")
      .select("id, product_id, shipped_qty, inbound_shipments(id, shipment_number, status)")
      .in("product_id", foundIds),
    supabase
      .from("receiving_lines")
      .select("id, product_id, inbound_shipment_line_id, received_qty, receivings(id, receiving_number, status)")
      .in("product_id", foundIds),
    supabase
      .from("retailer_order_items")
      .select("id, product_id, quantity, retailer_orders(id, order_number, order_status, payment_status)")
      .in("product_id", foundIds),
  ]);

  // Inventory map
  const invMap = new Map<string, { onHand: number; hold: number; damaged: number }>();
  for (const b of balances ?? []) {
    const cur = invMap.get(b.product_id) ?? { onHand: 0, hold: 0, damaged: 0 };
    cur.onHand += Number(b.qty_on_hand || 0);
    cur.hold += Number(b.qty_hold || 0);
    cur.damaged += Number(b.qty_damaged || 0);
    invMap.set(b.product_id, cur);
  }

  // Finalized received qty per inbound_shipment_line_id
  const finalizedReceivedByShipLine = new Map<string, number>();
  const openRecMap = new Map<string, Map<string, { id: string; receivingNumber: string; status: string }>>();
  for (const rl of (recLines as any[]) ?? []) {
    const rec = Array.isArray(rl.receivings) ? rl.receivings[0] : rl.receivings;
    if (!rec) continue;
    if (String(rec.status || "").toUpperCase() === "FINALIZED" && rl.inbound_shipment_line_id) {
      finalizedReceivedByShipLine.set(
        rl.inbound_shipment_line_id,
        (finalizedReceivedByShipLine.get(rl.inbound_shipment_line_id) || 0) + Number(rl.received_qty || 0)
      );
    }
    if (isOpenReceiving(rec.status)) {
      const m = openRecMap.get(rl.product_id) ?? new Map();
      m.set(rec.id, {
        id: rec.id,
        receivingNumber: rec.receiving_number || rec.id,
        status: rec.status || "UNKNOWN",
      });
      openRecMap.set(rl.product_id, m);
    }
  }

  // Open POs
  const openPoMap = new Map<
    string,
    Map<string, { id: string; poNumber: string; poStatus: string; fulfillmentStatus: string }>
  >();
  for (const pl of (poLines as any[]) ?? []) {
    const po = Array.isArray(pl.purchase_orders) ? pl.purchase_orders[0] : pl.purchase_orders;
    if (!po) continue;
    if (isOpenPurchaseOrder(po.po_status, po.fulfillment_status)) {
      const m = openPoMap.get(pl.product_id) ?? new Map();
      m.set(po.id, {
        id: po.id,
        poNumber: po.po_number || po.id,
        poStatus: po.po_status || "UNKNOWN",
        fulfillmentStatus: po.fulfillment_status || "UNKNOWN",
      });
      openPoMap.set(pl.product_id, m);
    }
  }

  // Open Inbound Shipments
  const openShipMap = new Map<
    string,
    Map<string, { id: string; shipmentNumber: string; status: string; remainingQty: number }>
  >();
  for (const sl of (shipLines as any[]) ?? []) {
    const s = Array.isArray(sl.inbound_shipments) ? sl.inbound_shipments[0] : sl.inbound_shipments;
    if (!s) continue;
    const shipped = Number(sl.shipped_qty || 0);
    const finalizedRec = finalizedReceivedByShipLine.get(sl.id) || 0;
    const remaining = Math.max(0, shipped - finalizedRec);
    if (isOpenInboundShipment(s.status, remaining)) {
      const m = openShipMap.get(sl.product_id) ?? new Map();
      const prev = m.get(s.id);
      m.set(s.id, {
        id: s.id,
        shipmentNumber: s.shipment_number || s.id,
        status: s.status || "UNKNOWN",
        remainingQty: (prev?.remainingQty || 0) + remaining,
      });
      openShipMap.set(sl.product_id, m);
    }
  }

  // Open Retailer Orders
  const openOrderMap = new Map<
    string,
    Map<string, { id: string; orderNumber: string; orderStatus: string; paymentStatus: string }>
  >();
  for (const oi of (orderItems as any[]) ?? []) {
    const o = Array.isArray(oi.retailer_orders) ? oi.retailer_orders[0] : oi.retailer_orders;
    if (!o) continue;
    if (isOpenRetailerOrder(o.order_status)) {
      const m = openOrderMap.get(oi.product_id) ?? new Map();
      m.set(o.id, {
        id: o.id,
        orderNumber: o.order_number || o.id,
        orderStatus: o.order_status || "UNKNOWN",
        paymentStatus: o.payment_status || "UNKNOWN",
      });
      openOrderMap.set(oi.product_id, m);
    }
  }

  const eligible: TradingArchivePreflightItem[] = [];
  const blocked: TradingArchivePreflightItem[] = [];

  for (const id of uniqueIds) {
    const p = productById.get(id);
    if (!p) continue;
    const info = (p.price_additional_info as any) || {};
    const ov = info.admin_overrides || {};
    const inv = invMap.get(p.id) ?? { onHand: 0, hold: 0, damaged: 0 };

    const deps: TradingArchiveDependencies = {
      qtyOnHand: inv.onHand,
      qtyHold: inv.hold,
      qtyDamaged: inv.damaged,
      openPurchaseOrders: Array.from(openPoMap.get(p.id)?.values() ?? []),
      openInboundShipments: Array.from(openShipMap.get(p.id)?.values() ?? []),
      openReceivings: Array.from(openRecMap.get(p.id)?.values() ?? []),
      openRetailerOrders: Array.from(openOrderMap.get(p.id)?.values() ?? []),
    };

    const item = evaluateArchiveEligibility(
      {
        id: p.id,
        name: resolveProductName(p),
        letusto_sku: p.letusto_sku,
        manufacture_sku: p.manufacture_sku,
        override_letusto_sku: ov.letusto_sku,
        override_manufacture_sku: ov.manufacture_sku,
        trading_status: p.trading_status || (p.selection_status === "SELECTED" ? "active" : "inactive"),
        retailer_visibility: p.retailer_visibility || "hidden",
        trading_archived_at: p.trading_archived_at || null,
        trading_archive_version: p.trading_archive_version ?? 1,
      },
      deps
    );

    if (item.eligible) {
      eligible.push(item);
    } else {
      blocked.push(item);
    }
  }

  return { eligible, blocked, notFoundIds, productById };
}

/**
 * Preflight check for single or bulk Trading Product archiving.
 * Server-side admin-only. Never mutates state.
 */
export async function preflightTradingArchive(
  productIds: string[]
): Promise<PreflightTradingArchiveResult> {
  try {
    await verifyAdminSession();
    const supabase = createAdminClient();
    const uniqueIds = Array.from(new Set((productIds ?? []).filter(Boolean)));

    if (uniqueIds.length === 0) {
      return {
        success: false,
        error: "선택된 제품이 없습니다.",
        eligible: [],
        blocked: [],
        notFoundIds: [],
      };
    }

    const { eligible, blocked, notFoundIds } = await computePreflightForIds(supabase, uniqueIds);

    return {
      success: true,
      checkedAt: new Date().toISOString(),
      eligible,
      blocked,
      notFoundIds,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "보관 사전 점검 중 오류가 발생했습니다.",
      eligible: [],
      blocked: [],
      notFoundIds: [],
    };
  }
}

/**
 * Archive a single Trading Product with server-side dependency revalidation,
 * optimistic concurrency protection, and audit logging.
 */
export async function archiveTradingProduct(
  productId: string,
  input: { reason: string; expectedVersion?: number }
): Promise<ArchiveTradingProductResult> {
  try {
    const { userId } = await verifyAdminSession();
    const supabase = createAdminClient();

    const trimmedReason = String(input?.reason ?? "").trim();
    if (!trimmedReason) {
      return { success: false, error: "보관 사유를 입력해 주세요." };
    }

    const { eligible, blocked, notFoundIds, productById } = await computePreflightForIds(supabase, [
      productId,
    ]);

    if (notFoundIds.includes(productId)) {
      return { success: false, error: "제품 정보를 찾을 수 없습니다." };
    }

    if (blocked.length > 0) {
      const b = blocked[0];
      const summary = b.blockers.map((x) => x.detail).join(" / ");
      return {
        success: false,
        error: `보관 불가: ${summary}`,
        blockers: b.blockers,
      };
    }

    const target = eligible[0];
    const currentProd = productById.get(productId);
    const currentVersion = Number(currentProd?.trading_archive_version ?? 1);

    if (
      typeof input.expectedVersion === "number" &&
      input.expectedVersion !== currentVersion
    ) {
      return {
        success: false,
        conflict: true,
        error: "다른 관리자에 의해 제품 상태가 변경되었습니다. 새로고침 후 다시 시도해 주세요.",
      };
    }

    const nowIso = new Date().toISOString();
    const nextVersion = currentVersion + 1;

    // Optimistic concurrency guarded update: requires still unarchived & matching version
    const { data: updatedRows, error: updateErr } = await supabase
      .from("products")
      .update({
        trading_archived_at: nowIso,
        trading_archived_by: userId,
        trading_archive_reason: trimmedReason,
        trading_archive_version: nextVersion,
        retailer_visibility: "hidden",
        updated_at: nowIso,
      })
      .eq("id", productId)
      .is("trading_archived_at", null)
      .eq("trading_archive_version", currentVersion)
      .select("id, trading_archived_at, trading_archive_version");

    if (updateErr) {
      return { success: false, error: `보관 처리 실패: ${updateErr.message}` };
    }

    if (!updatedRows || updatedRows.length === 0) {
      return {
        success: false,
        conflict: true,
        error: "동시 수정 충돌이 발생했습니다. 페이지를 새로고침 후 다시 확인해 주세요.",
      };
    }

    // Write audit history (actor, timestamp, reason, outcome)
    try {
      await supabase.from("trading_product_history").insert({
        product_id: productId,
        change_type: "ARCHIVE",
        field_name: "trading_archived_at",
        before_value: {
          trading_archived_at: null,
          trading_status: target.tradingStatus,
          retailer_visibility: target.retailerVisibility,
          trading_archive_version: currentVersion,
        },
        after_value: {
          trading_archived_at: nowIso,
          trading_archived_by: userId,
          trading_status: target.tradingStatus,
          retailer_visibility: "hidden",
          trading_archive_version: nextVersion,
          outcome: "ARCHIVED",
        },
        reason: trimmedReason,
        created_by: userId,
      });
    } catch {
      // Non-fatal audit insert error
    }

    try {
      revalidateAllProductPaths(productId);
    } catch {
      // Ignore revalidation errors
    }

    return {
      success: true,
      archivedAt: nowIso,
      archiveVersion: nextVersion,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "보관 처리 중 오류가 발생했습니다.",
    };
  }
}

/**
 * Bulk archive selected Trading Products.
 * Revalidates EVERY selected record server-side before mutating anything.
 * Protects CABW-001, DR120-SB-001, inventory, open POs/shipments/receivings/orders,
 * and concurrent updates.
 */
export async function bulkArchiveTradingProducts(input: {
  productIds: string[];
  reason: string;
  expectedVersions?: Record<string, number>;
}): Promise<BulkArchiveTradingProductsResult> {
  try {
    const { userId } = await verifyAdminSession();
    const supabase = createAdminClient();

    const uniqueIds = Array.from(new Set((input?.productIds ?? []).filter(Boolean)));
    const trimmedReason = String(input?.reason ?? "").trim();

    if (uniqueIds.length === 0) {
      return {
        success: false,
        error: "보관할 제품을 1개 이상 선택해 주세요.",
        archivedIds: [],
        blockedItems: [],
        conflictIds: [],
        notFoundIds: [],
      };
    }

    if (!trimmedReason) {
      return {
        success: false,
        error: "일괄 보관 사유를 입력해 주세요.",
        archivedIds: [],
        blockedItems: [],
        conflictIds: [],
        notFoundIds: [],
      };
    }

    const { eligible, blocked, notFoundIds, productById } = await computePreflightForIds(
      supabase,
      uniqueIds
    );

    const batchId = randomUUID();
    const nowIso = new Date().toISOString();
    const archivedIds: string[] = [];
    const conflictIds: string[] = [];

    for (const item of eligible) {
      const currentProd = productById.get(item.id);
      const currentVersion = Number(currentProd?.trading_archive_version ?? 1);
      const expectedVersion = input.expectedVersions?.[item.id];

      if (typeof expectedVersion === "number" && expectedVersion !== currentVersion) {
        conflictIds.push(item.id);
        continue;
      }

      const nextVersion = currentVersion + 1;
      const { data: updatedRows, error: updateErr } = await supabase
        .from("products")
        .update({
          trading_archived_at: nowIso,
          trading_archived_by: userId,
          trading_archive_reason: trimmedReason,
          trading_archive_version: nextVersion,
          retailer_visibility: "hidden",
          updated_at: nowIso,
        })
        .eq("id", item.id)
        .is("trading_archived_at", null)
        .eq("trading_archive_version", currentVersion)
        .select("id");

      if (updateErr || !updatedRows || updatedRows.length === 0) {
        conflictIds.push(item.id);
        continue;
      }

      archivedIds.push(item.id);

      try {
        await supabase.from("trading_product_history").insert({
          product_id: item.id,
          change_type: "ARCHIVE",
          field_name: "trading_archived_at",
          before_value: {
            trading_archived_at: null,
            trading_status: item.tradingStatus,
            retailer_visibility: item.retailerVisibility,
            trading_archive_version: currentVersion,
          },
          after_value: {
            trading_archived_at: nowIso,
            trading_archived_by: userId,
            trading_status: item.tradingStatus,
            retailer_visibility: "hidden",
            trading_archive_version: nextVersion,
            batch_id: batchId,
            outcome: "ARCHIVED",
          },
          reason: trimmedReason,
          created_by: userId,
        });
      } catch {
        // Non-fatal audit insert error
      }
    }

    if (archivedIds.length > 0) {
      try {
        revalidateAllProductPaths(archivedIds[0]);
      } catch {
        // Ignore revalidation errors
      }
    }

    return {
      success: archivedIds.length > 0 || (blocked.length === 0 && conflictIds.length === 0),
      batchId,
      archivedIds,
      blockedItems: blocked,
      conflictIds,
      notFoundIds,
      archivedAt: archivedIds.length > 0 ? nowIso : undefined,
      error:
        archivedIds.length === 0 && (blocked.length > 0 || conflictIds.length > 0)
          ? "선택한 제품 중 보관 가능한 항목이 없거나 동시 수정 충돌이 발생했습니다."
          : undefined,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "일괄 보관 처리 중 오류가 발생했습니다.",
      archivedIds: [],
      blockedItems: [],
      conflictIds: [],
      notFoundIds: [],
    };
  }
}

/**
 * Restore an archived Trading Product.
 * Preserves existing operational status, pricing, and history.
 * NEVER auto-publishes to Retailer Hub (retailer_visibility remains 'hidden').
 */
export async function restoreTradingProduct(
  productId: string,
  input: { reason: string; expectedVersion?: number }
): Promise<RestoreTradingProductResult> {
  try {
    const { userId } = await verifyAdminSession();
    const supabase = createAdminClient();

    const trimmedReason = String(input?.reason ?? "").trim();
    if (!trimmedReason) {
      return { success: false, error: "복원 사유를 입력해 주세요." };
    }

    const { data: currentProd, error: fetchErr } = await supabase
      .from("products")
      .select(
        "id, trading_status, retailer_visibility, trading_archived_at, trading_archived_by, trading_archive_reason, trading_archive_version"
      )
      .eq("id", productId)
      .maybeSingle();

    if (fetchErr || !currentProd) {
      return { success: false, error: "제품 정보를 찾을 수 없습니다." };
    }

    if (!currentProd.trading_archived_at) {
      return { success: false, error: "이미 복원되었거나 보관 상태가 아닌 제품입니다." };
    }

    const currentVersion = Number(currentProd.trading_archive_version ?? 1);
    if (
      typeof input.expectedVersion === "number" &&
      input.expectedVersion !== currentVersion
    ) {
      return {
        success: false,
        conflict: true,
        error: "다른 관리자에 의해 제품 상태가 변경되었습니다. 새로고침 후 다시 시도해 주세요.",
      };
    }

    const nowIso = new Date().toISOString();
    const nextVersion = currentVersion + 1;

    // Restore: clear archive fields, KEEP retailer_visibility = 'hidden' (never auto-publish!),
    // DO NOT modify trading_status or any prices.
    const { data: updatedRows, error: updateErr } = await supabase
      .from("products")
      .update({
        trading_archived_at: null,
        trading_archived_by: null,
        trading_archive_reason: null,
        trading_archive_version: nextVersion,
        retailer_visibility: "hidden",
        updated_at: nowIso,
      })
      .eq("id", productId)
      .not("trading_archived_at", "is", null)
      .eq("trading_archive_version", currentVersion)
      .select("id, trading_archive_version");

    if (updateErr) {
      return { success: false, error: `복원 처리 실패: ${updateErr.message}` };
    }

    if (!updatedRows || updatedRows.length === 0) {
      return {
        success: false,
        conflict: true,
        error: "동시 수정 충돌이 발생했습니다. 페이지를 새로고침 후 다시 확인해 주세요.",
      };
    }

    try {
      await supabase.from("trading_product_history").insert({
        product_id: productId,
        change_type: "RESTORE",
        field_name: "trading_archived_at",
        before_value: {
          trading_archived_at: currentProd.trading_archived_at,
          trading_archived_by: currentProd.trading_archived_by,
          trading_archive_reason: currentProd.trading_archive_reason,
          trading_status: currentProd.trading_status,
          retailer_visibility: currentProd.retailer_visibility,
          trading_archive_version: currentVersion,
        },
        after_value: {
          trading_archived_at: null,
          trading_status: currentProd.trading_status,
          retailer_visibility: "hidden",
          trading_archive_version: nextVersion,
          outcome: "RESTORED",
        },
        reason: trimmedReason,
        created_by: userId,
      });
    } catch {
      // Non-fatal audit insert error
    }

    try {
      revalidateAllProductPaths(productId);
    } catch {
      // Ignore revalidation errors
    }

    return {
      success: true,
      archiveVersion: nextVersion,
    };
  } catch (err: any) {
    return {
      success: false,
      error: err?.message || "복원 처리 중 오류가 발생했습니다.",
    };
  }
}
