"use client";

import React, { useState } from "react";
import { useRouter } from "next/navigation";
import type { CanonicalLogisticsSnapshot } from "@/lib/landed-cost-v1/canonical-logistics";
import { updateCanonicalProductLogisticsAction } from "@/lib/landed-cost-v1/canonical-logistics-actions";

interface TradingCanonicalLogisticsCardProps {
  productId: string;
  initialLogistics: CanonicalLogisticsSnapshot;
}

export function TradingCanonicalLogisticsCard({
  productId,
  initialLogistics,
}: TradingCanonicalLogisticsCardProps) {
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const eff = initialLogistics.effective;
  const [packQtyStr, setPackQtyStr] = useState(eff.cartonPackQty != null ? String(eff.cartonPackQty) : "");
  const [widthStr, setWidthStr] = useState(eff.cartonWidthCm != null ? String(eff.cartonWidthCm) : "");
  const [depthStr, setDepthStr] = useState(eff.cartonDepthCm != null ? String(eff.cartonDepthCm) : "");
  const [heightStr, setHeightStr] = useState(eff.cartonHeightCm != null ? String(eff.cartonHeightCm) : "");
  const [weightKgStr, setWeightKgStr] = useState(eff.cartonWeightKg != null ? String(eff.cartonWeightKg) : "");
  const [pkgWeightGStr, setPkgWeightGStr] = useState(eff.packageWeightG != null ? String(eff.packageWeightG) : "");

  const parseOptNum = (s: string): number | null => {
    if (!s.trim()) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };

  const handleSave = async () => {
    if (saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const res = await updateCanonicalProductLogisticsAction(productId, {
        expectedUpdatedAt: initialLogistics.updatedAt,
        packageWeightG: parseOptNum(pkgWeightGStr),
        cartonPackQty: parseOptNum(packQtyStr),
        cartonWidthCm: parseOptNum(widthStr),
        cartonDepthCm: parseOptNum(depthStr),
        cartonHeightCm: parseOptNum(heightStr),
        cartonWeightKg: parseOptNum(weightKgStr),
      });
      if (res.success) {
        setFeedback({
          type: "success",
          text: "공유 카탈로그 물류 스펙이 저장되었습니다. Catalog와 Trading 양쪽에 즉시 반영됩니다.",
        });
        setEditing(false);
        router.refresh();
      } else {
        setFeedback({ type: "error", text: res.error || "물류 정보 저장에 실패했습니다." });
      }
    } catch (e: any) {
      setFeedback({ type: "error", text: e?.message || "물류 정보 저장 중 오류가 발생했습니다." });
    } finally {
      setSaving(false);
    }
  };

  const combinedPkgWeightKg =
    eff.packageWeightG != null && eff.cartonPackQty != null
      ? (eff.packageWeightG * eff.cartonPackQty) / 1000
      : null;

  return (
    <div
      data-testid="trading-canonical-logistics-card"
      className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/30 space-y-3"
    >
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
        <div>
          <h4 className="text-[11px] font-bold text-zinc-800 dark:text-zinc-200 uppercase tracking-wider">
            📦 Shared Catalog Logistics (단일 소스 물류 스펙 · Catalog 연동)
          </h4>
          <p className="text-[10px] text-zinc-500 dark:text-zinc-400">
            수정 시 Product Catalog 원본 물류 오버라이드와 동일한 소스를 업데이트하며 공급사 마스터 가격/판매가는 변경하지 않습니다.
          </p>
        </div>
        <button
          type="button"
          data-testid="toggle-edit-canonical-logistics-btn"
          onClick={() => {
            setFeedback(null);
            setEditing((v) => !v);
          }}
          className="px-3 py-1.5 rounded-lg border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-900 text-[11px] font-bold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
        >
          {editing ? "취소" : "✏️ 물류 스펙 수정"}
        </button>
      </div>

      {!editing ? (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
          <div className="p-2.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800">
            <div className="text-[10px] text-zinc-400">Carton Pack Qty</div>
            <div className="font-mono font-bold mt-0.5">{eff.cartonPackQty != null ? `${eff.cartonPackQty} EA` : "—"}</div>
          </div>
          <div className="p-2.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800">
            <div className="text-[10px] text-zinc-400">Carton W×D×H (cm)</div>
            <div className="font-mono font-bold mt-0.5">
              {eff.cartonWidthCm != null && eff.cartonDepthCm != null && eff.cartonHeightCm != null
                ? `${eff.cartonWidthCm}×${eff.cartonDepthCm}×${eff.cartonHeightCm}`
                : "—"}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800">
            <div className="text-[10px] text-zinc-400">Derived CBM</div>
            <div className="font-mono font-bold text-indigo-600 dark:text-indigo-400 mt-0.5">
              {eff.derivedCartonCbm != null ? eff.derivedCartonCbm.toFixed(5) : "—"}
            </div>
          </div>
          <div className="p-2.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800">
            <div className="text-[10px] text-zinc-400">Carton Weight (kg)</div>
            <div className="font-mono font-bold mt-0.5">{eff.cartonWeightKg != null ? `${eff.cartonWeightKg} kg` : "—"}</div>
          </div>
          <div className="p-2.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800">
            <div className="text-[10px] text-zinc-400">Unit Pkg Weight (g)</div>
            <div className="font-mono font-bold mt-0.5">{eff.packageWeightG != null ? `${eff.packageWeightG} g` : "—"}</div>
          </div>
          <div className="p-2.5 rounded-lg bg-white dark:bg-zinc-900 border border-zinc-200/70 dark:border-zinc-800">
            <div className="text-[10px] text-zinc-400">Combined Unit Wt</div>
            <div className="font-mono font-bold mt-0.5">
              {combinedPkgWeightKg != null ? `${combinedPkgWeightKg.toFixed(2)} kg` : "—"}
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-3">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
            <div>
              <label className="block text-[10px] text-zinc-500 mb-1">Carton Pack Qty (EA)</label>
              <input
                type="number"
                min="1"
                value={packQtyStr}
                onChange={(e) => setPackQtyStr(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900 text-right font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-500 mb-1">Width (cm)</label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                value={widthStr}
                onChange={(e) => setWidthStr(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900 text-right font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-500 mb-1">Depth (cm)</label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                value={depthStr}
                onChange={(e) => setDepthStr(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900 text-right font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-500 mb-1">Height (cm)</label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                value={heightStr}
                onChange={(e) => setHeightStr(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900 text-right font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-500 mb-1">Carton Weight (kg)</label>
              <input
                type="number"
                step="0.1"
                min="0.1"
                data-testid="edit-canonical-carton-weight"
                value={weightKgStr}
                onChange={(e) => setWeightKgStr(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900 text-right font-mono"
              />
            </div>
            <div>
              <label className="block text-[10px] text-zinc-500 mb-1">Unit Pkg Weight (g)</label>
              <input
                type="number"
                step="1"
                min="1"
                value={pkgWeightGStr}
                onChange={(e) => setPkgWeightGStr(e.target.value)}
                className="w-full px-2.5 py-1.5 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-900 text-right font-mono"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditing(false)}
              className="px-3 py-1.5 rounded-lg border border-zinc-200 dark:border-zinc-700 text-xs font-semibold cursor-pointer"
            >
              취소
            </button>
            <button
              type="button"
              data-testid="save-canonical-logistics-btn"
              disabled={saving}
              onClick={handleSave}
              className="px-4 py-1.5 rounded-lg bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 text-xs font-bold disabled:opacity-40 cursor-pointer"
            >
              {saving ? "저장 중..." : "공유 물류 스펙 저장"}
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-2.5 rounded-lg border text-[11px] font-semibold ${
            feedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-300"
              : "bg-red-50 border-red-200 text-red-800 dark:bg-red-950/30 dark:border-red-800 dark:text-red-300"
          }`}
        >
          {feedback.text}
        </div>
      )}
    </div>
  );
}
