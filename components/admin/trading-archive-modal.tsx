"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  archiveTradingProduct,
  bulkArchiveTradingProducts,
  preflightTradingArchive,
  restoreTradingProduct,
} from "@/lib/product/trading-archive-actions";
import type { TradingArchivePreflightItem } from "@/lib/product/trading-archive";

interface ArchiveModalProps {
  open: boolean;
  productIds: string[];
  onClose: () => void;
  onCompleted: (result: {
    archivedIds: string[];
    archivedAt: string;
    reason: string;
    blockedCount: number;
    conflictCount: number;
  }) => void;
}

export function TradingArchiveSafetyModal({
  open,
  productIds,
  onClose,
  onCompleted,
}: ArchiveModalProps) {
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [checkedAt, setCheckedAt] = useState<string | null>(null);
  const [eligibleItems, setEligibleItems] = useState<TradingArchivePreflightItem[]>([]);
  const [blockedItems, setBlockedItems] = useState<TradingArchivePreflightItem[]>([]);
  const [selectedEligibleIds, setSelectedEligibleIds] = useState<Set<string>>(new Set());
  const [reason, setReason] = useState("");
  const [confirmed, setConfirmed] = useState(false);

  const idsKey = useMemo(() => productIds.join(","), [productIds]);

  useEffect(() => {
    if (!open || productIds.length === 0) return;
    let cancelled = false;

    const runPreflight = async () => {
      setLoading(true);
      setError(null);
      setReason("");
      setConfirmed(false);
      setEligibleItems([]);
      setBlockedItems([]);
      setSelectedEligibleIds(new Set());

      const res = await preflightTradingArchive(productIds);
      if (cancelled) return;

      if (!res.success) {
        setError(res.error || "사전 점검에 실패했습니다.");
      } else {
        setCheckedAt(res.checkedAt || null);
        setEligibleItems(res.eligible);
        setBlockedItems(res.blocked);
        setSelectedEligibleIds(new Set(res.eligible.map((item) => item.id)));
      }
      setLoading(false);
    };

    runPreflight();
    return () => {
      cancelled = true;
    };
  }, [open, idsKey]);

  if (!open) return null;

  const isSingle = productIds.length === 1;
  const selectedCount = selectedEligibleIds.size;

  const toggleEligible = (id: string) => {
    setSelectedEligibleIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleToggleAllEligible = () => {
    if (selectedEligibleIds.size === eligibleItems.length) {
      setSelectedEligibleIds(new Set());
    } else {
      setSelectedEligibleIds(new Set(eligibleItems.map((i) => i.id)));
    }
  };

  const handleSubmit = async () => {
    const trimmedReason = reason.trim();
    if (selectedCount === 0) {
      setError("보관할 가능 항목을 1개 이상 선택해 주세요.");
      return;
    }
    if (!trimmedReason) {
      setError("보관 사유를 입력해 주세요.");
      return;
    }
    if (!confirmed) {
      setError("보관 처리 확인 체크박스를 선택해 주세요.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const chosenItems = eligibleItems.filter((item) => selectedEligibleIds.has(item.id));

      if (isSingle && chosenItems.length === 1) {
        const target = chosenItems[0];
        const res = await archiveTradingProduct(target.id, {
          reason: trimmedReason,
          expectedVersion: target.archiveVersion,
        });
        if (!res.success) {
          setError(res.error || "보관 처리에 실패했습니다.");
          setSubmitting(false);
          return;
        }
        onCompleted({
          archivedIds: [target.id],
          archivedAt: res.archivedAt || new Date().toISOString(),
          reason: trimmedReason,
          blockedCount: blockedItems.length,
          conflictCount: 0,
        });
        return;
      }

      const expectedVersions: Record<string, number> = {};
      for (const item of chosenItems) {
        expectedVersions[item.id] = item.archiveVersion;
      }

      const res = await bulkArchiveTradingProducts({
        productIds: chosenItems.map((i) => i.id),
        reason: trimmedReason,
        expectedVersions,
      });

      if (!res.success && res.archivedIds.length === 0) {
        setError(res.error || "일괄 보관 처리에 실패했습니다.");
        setSubmitting(false);
        return;
      }

      onCompleted({
        archivedIds: res.archivedIds,
        archivedAt: res.archivedAt || new Date().toISOString(),
        reason: trimmedReason,
        blockedCount: blockedItems.length + res.blockedItems.length,
        conflictCount: res.conflictIds.length,
      });
    } catch (err: any) {
      setError(err?.message || "보관 처리 중 오류가 발생했습니다.");
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      data-testid="trading-archive-safety-modal"
    >
      <div className="bg-white dark:bg-zinc-900 rounded-2xl max-w-3xl w-full max-h-[88vh] flex flex-col border border-zinc-200 dark:border-zinc-800 shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-zinc-200 dark:border-zinc-800 flex items-center justify-between">
          <div>
            <h3 className="text-base font-bold text-zinc-950 dark:text-white">
              {isSingle ? "거래 대상 제품 보관 (Archive)" : `일괄 보관 사전 점검 (선택 ${productIds.length}건)`}
            </h3>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
              재고, 진행 중 발주(PO), 입고 선적/검수, 미완료 주문 및 보호 SKU를 실시간 검증합니다. 기존 데이터는 삭제되지 않습니다.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="text-xs font-semibold text-zinc-500 hover:text-zinc-900 dark:hover:text-white px-2 py-1 rounded-lg cursor-pointer"
          >
            ✕
          </button>
        </div>

        {/* Body */}
        <div className="p-6 overflow-y-auto space-y-4 flex-1">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          {loading ? (
            <div className="py-10 text-center text-xs text-zinc-500 dark:text-zinc-400">
              재고 · 발주 · 선적 · 주문 의존성을 서버에서 실시간 검증 중입니다...
            </div>
          ) : (
            <>
              {/* Summary Strip */}
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 p-3 bg-zinc-50 dark:bg-zinc-950">
                  <div className="text-[10px] font-bold text-zinc-400 uppercase">선택됨</div>
                  <div className="text-lg font-extrabold text-zinc-900 dark:text-white">{productIds.length}</div>
                </div>
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-900/60 p-3 bg-emerald-50/50 dark:bg-emerald-950/20">
                  <div className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 uppercase">보관 가능 (Eligible)</div>
                  <div className="text-lg font-extrabold text-emerald-700 dark:text-emerald-300">
                    {selectedCount} <span className="text-xs font-medium opacity-70">/ {eligibleItems.length}</span>
                  </div>
                </div>
                <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 p-3 bg-rose-50/50 dark:bg-rose-950/20">
                  <div className="text-[10px] font-bold text-rose-600 dark:text-rose-400 uppercase">보관 불가 (Blocked)</div>
                  <div className="text-lg font-extrabold text-rose-700 dark:text-rose-300">{blockedItems.length}</div>
                </div>
              </div>

              {/* Blocked Section */}
              {blockedItems.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-rose-700 dark:text-rose-400">
                      보관 차단 항목 ({blockedItems.length}건) — 실행에서 자동 제외됩니다
                    </h4>
                  </div>
                  <div className="rounded-xl border border-rose-200 dark:border-rose-900/60 divide-y divide-rose-100 dark:divide-rose-900/40 max-h-48 overflow-y-auto">
                    {blockedItems.map((item) => (
                      <div key={item.id} className="p-3 bg-rose-50/30 dark:bg-rose-950/10 flex flex-col gap-1">
                        <div className="flex items-center justify-between gap-2">
                          <div className="text-xs font-bold text-zinc-900 dark:text-white truncate">
                            {item.name}
                          </div>
                          <div className="text-[11px] font-mono text-zinc-500 shrink-0">
                            {item.letustoSku || item.manufactureSku || item.id.slice(0, 8)}
                          </div>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                          {item.blockers.map((b, idx) => (
                            <span
                              key={`${item.id}-${b.code}-${idx}`}
                              className="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-semibold bg-rose-100 text-rose-800 dark:bg-rose-900/50 dark:text-rose-200"
                            >
                              {b.label}: {b.detail}
                            </span>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {/* Eligible Section (with deselection) */}
              {eligibleItems.length > 0 && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-bold text-emerald-700 dark:text-emerald-400">
                      보관 가능 항목 ({selectedCount} / {eligibleItems.length}건 선택) — 개별 선택 해제 가능
                    </h4>
                    {eligibleItems.length > 1 && (
                      <button
                        type="button"
                        onClick={handleToggleAllEligible}
                        className="text-[11px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                      >
                        {selectedCount === eligibleItems.length ? "전체 해제" : "전체 선택"}
                      </button>
                    )}
                  </div>
                  <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 divide-y divide-zinc-100 dark:divide-zinc-800 max-h-48 overflow-y-auto">
                    {eligibleItems.map((item) => {
                      const isChecked = selectedEligibleIds.has(item.id);
                      return (
                        <label
                          key={item.id}
                          className="p-2.5 flex items-center justify-between gap-3 hover:bg-zinc-50 dark:hover:bg-zinc-800/50 cursor-pointer"
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <input
                              type="checkbox"
                              checked={isChecked}
                              onChange={() => toggleEligible(item.id)}
                              className="rounded border-zinc-300 dark:border-zinc-600 cursor-pointer"
                            />
                            <div className="min-w-0">
                              <div className="text-xs font-semibold text-zinc-900 dark:text-white truncate">
                                {item.name}
                              </div>
                              <div className="text-[10px] text-zinc-500 font-mono">
                                SKU: {item.letustoSku || "—"} / Brand SKU: {item.manufactureSku || "—"} · 상태: {item.tradingStatus}
                              </div>
                            </div>
                          </div>
                          <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400 shrink-0">
                            재고 0 · 미완료 거래 0
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Reason + Explicit Confirmation */}
              {eligibleItems.length > 0 && (
                <div className="space-y-3 pt-2 border-t border-zinc-200 dark:border-zinc-800">
                  <div className="space-y-1">
                    <label className="block text-xs font-bold text-zinc-700 dark:text-zinc-300">
                      보관 사유 (필수) <span className="text-rose-500">*</span>
                    </label>
                    <input
                      type="text"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                      placeholder="예: 테스트/샘플 품목 정리, 시즌 종료 보관 등"
                      className="w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2 text-xs text-zinc-900 dark:text-white outline-none focus:border-zinc-500"
                    />
                  </div>

                  <label className="flex items-start gap-2.5 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900/50 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmed}
                      onChange={(e) => setConfirmed(e.target.checked)}
                      className="mt-0.5 rounded border-amber-400 cursor-pointer"
                    />
                    <span className="text-[11px] text-amber-900 dark:text-amber-200 leading-relaxed">
                      선택한 <strong>{selectedCount}개</strong> 제품을 보관(Archive) 처리합니다. 보관된 제품은 기본 목록과 Retailer Hub 신규 주문에서 즉시 제외되며, 기존 주문·재고·발주·가격·원가 이력은 삭제되지 않고 보존됩니다.
                    </span>
                  </label>
                </div>
              )}

              {checkedAt && (
                <div className="text-[10px] text-zinc-400 text-right">
                  사전 점검 시각: {new Date(checkedAt).toLocaleString()} (실행 시 서버에서 재검증)
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="px-6 py-4 border-t border-zinc-200 dark:border-zinc-800 flex justify-end gap-2 bg-zinc-50/70 dark:bg-zinc-950/50">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300 bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 rounded-xl cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            onClick={handleSubmit}
            disabled={loading || submitting || selectedCount === 0 || !reason.trim() || !confirmed}
            className="px-4 py-2 text-xs font-bold text-white bg-rose-600 hover:bg-rose-700 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl cursor-pointer shadow-xs"
          >
            {submitting ? "처리 중..." : `선택 ${selectedCount}건 보관 실행`}
          </button>
        </div>
      </div>
    </div>
  );
}

interface RestoreModalProps {
  open: boolean;
  product: {
    id: string;
    name: string;
    letusto_sku?: string | null;
    manufacture_sku?: string | null;
    trading_archived_at?: string | null;
    trading_archive_reason?: string | null;
    trading_archive_version?: number;
  } | null;
  onClose: () => void;
  onRestored: (result: { productId: string; archiveVersion: number }) => void;
}

export function TradingRestoreModal({ open, product, onClose, onRestored }: RestoreModalProps) {
  const [reason, setReason] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setReason("");
      setError(null);
      setSubmitting(false);
    }
  }, [open, product?.id]);

  if (!open || !product) return null;

  const handleRestore = async () => {
    const trimmed = reason.trim();
    if (!trimmed) {
      setError("복원 사유를 입력해 주세요.");
      return;
    }

    setSubmitting(true);
    setError(null);

    const res = await restoreTradingProduct(product.id, {
      reason: trimmed,
      expectedVersion: product.trading_archive_version,
    });

    if (!res.success) {
      setError(res.error || "복원 처리에 실패했습니다.");
      setSubmitting(false);
      return;
    }

    onRestored({
      productId: product.id,
      archiveVersion: res.archiveVersion ?? (product.trading_archive_version ?? 1) + 1,
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4"
      data-testid="trading-restore-modal"
    >
      <div className="bg-white dark:bg-zinc-900 rounded-2xl p-6 max-w-md w-full border border-zinc-200 dark:border-zinc-800 shadow-xl space-y-4">
        <div className="space-y-1">
          <h3 className="text-base font-bold text-zinc-950 dark:text-white">
            보관 제품 복원 (Restore)
          </h3>
          <p className="text-xs text-zinc-600 dark:text-zinc-300">
            <strong className="text-zinc-900 dark:text-white">{product.name}</strong>
            {product.letusto_sku ? ` (${product.letusto_sku})` : ""} 제품을 기본 거래 대상 목록으로 복원합니다.
          </p>
        </div>

        <div className="p-3 rounded-xl bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-900/50 text-[11px] text-blue-900 dark:text-blue-200 space-y-1">
          <p className="font-bold">복원 시 안전 원칙:</p>
          <ul className="list-disc list-inside space-y-0.5">
            <li>기존 운영 상태, 가격, 원가, 이력 데이터는 그대로 보존됩니다.</li>
            <li>Hub 노출 상태는 자동 게시되지 않고 <strong>비노출(Hidden)</strong>로 유지됩니다.</li>
          </ul>
          {product.trading_archive_reason && (
            <p className="pt-1 text-[10px] opacity-80">
              기존 보관 사유: {product.trading_archive_reason}
            </p>
          )}
        </div>

        {error && (
          <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs font-semibold text-rose-700 dark:text-rose-300">
            {error}
          </div>
        )}

        <div className="space-y-1">
          <label className="block text-xs font-bold text-zinc-700 dark:text-zinc-300">
            복원 사유 (필수) <span className="text-rose-500">*</span>
          </label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="예: 재운영 결정, 오보관 복구 등"
            className="w-full rounded-xl border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 px-3.5 py-2 text-xs text-zinc-900 dark:text-white outline-none focus:border-zinc-500"
          />
        </div>

        <div className="flex justify-end gap-2 pt-2">
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="px-4 py-2 text-xs font-semibold text-zinc-600 dark:text-zinc-300 bg-zinc-100 hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700 rounded-xl cursor-pointer"
          >
            취소
          </button>
          <button
            type="button"
            onClick={handleRestore}
            disabled={submitting || !reason.trim()}
            className="px-4 py-2 text-xs font-bold text-white bg-indigo-600 hover:bg-indigo-700 disabled:opacity-40 disabled:cursor-not-allowed rounded-xl cursor-pointer shadow-xs"
          >
            {submitting ? "복원 중..." : "복원 실행"}
          </button>
        </div>
      </div>
    </div>
  );
}
