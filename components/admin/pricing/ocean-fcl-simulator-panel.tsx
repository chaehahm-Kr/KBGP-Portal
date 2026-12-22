"use client";

import React, { useMemo, useState, useEffect } from "react";
import {
  calculateOceanFclLandedCost,
  calculateTargetMarginPricing,
  type ContainerType,
  type GlobalImportCostSettings,
  type LandedCostCalculationResult,
  type ProductLandedCostEstimateRecord,
  type ProductLandedCostOverrides,
  type ProductLogisticsInput,
  type ShippingMethodId,
  type ValueSource,
} from "@/lib/landed-cost-v1";
import { getProductLandedCostEstimateAction } from "@/lib/landed-cost-v1/server-actions";
import {
  applySimulationToCatalogAction,
  sendSimulationToTradingReviewAction,
} from "@/lib/landed-cost-v1/trading-simulator-actions";
import {
  buildExpressVsOceanComparison,
  resolveCatalogEstimateCost,
} from "@/lib/landed-cost-v1/trading-simulator-helpers";

interface SelectedProductInfo {
  id: string;
  name: string;
  letusto_sku?: string | null;
  manufacture_sku?: string | null;
  price_usd_fob?: number | null;
  package_width?: number | null;
  package_depth?: number | null;
  package_height?: number | null;
  package_weight?: number | null;
  carton_pack_qty?: number | null;
  carton_width?: number | null;
  carton_depth?: number | null;
  carton_height?: number | null;
  carton_weight?: number | null;
  trading_status?: string | null;
  selection_status?: string | null;
}

interface OceanFclSimulatorPanelProps {
  shippingMethod: ShippingMethodId;
  onShippingMethodChange: (method: ShippingMethodId) => void;
  globalSettings: GlobalImportCostSettings;
  selectedProduct: SelectedProductInfo | null;
  fobUnitCostUsd: number;
  expressResult: LandedCostCalculationResult | null;
  expressQuoteSourceLabel: string;
  expressQuoteDate: string | null;
  onOceanResultChange: (res: LandedCostCalculationResult | null, containerType: ContainerType) => void;
  onRequestSaveModal: () => void;
  lastSavedCalculationId?: string | null;
}

function sourceBadgeLabel(source: ValueSource | string | undefined): { label: string; cls: string } {
  switch (source) {
    case "SCENARIO_OVERRIDE":
      return { label: "Scenario Override", cls: "bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300" };
    case "PRODUCT_OVERRIDE":
      return { label: "Product Override", cls: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300" };
    case "TWODAY_API":
      return { label: "API Quote", cls: "bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300" };
    case "MANUAL_ESTIMATE":
      return { label: "Manual Quote", cls: "bg-purple-100 text-purple-800 dark:bg-purple-950/60 dark:text-purple-300" };
    case "PRODUCT_MASTER":
      return { label: "Product Master", cls: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300" };
    default:
      return { label: "Global Settings", cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300" };
  }
}

export function OceanFclSimulatorPanel({
  shippingMethod,
  onShippingMethodChange,
  globalSettings,
  selectedProduct,
  fobUnitCostUsd,
  expressResult,
  expressQuoteSourceLabel,
  expressQuoteDate,
  onOceanResultChange,
  onRequestSaveModal,
  lastSavedCalculationId,
}: OceanFclSimulatorPanelProps) {
  const [productEstimateRecord, setProductEstimateRecord] = useState<ProductLandedCostEstimateRecord | null>(null);
  const [legacyCatalogCost, setLegacyCatalogCost] = useState<number | null>(null);

  // Scenario-specific Ocean FCL overrides (do NOT alter Product Catalog until explicitly applied)
  const [containerType, setContainerType] = useState<ContainerType>(globalSettings.defaultContainerType || "40HQ");
  const [overrideImportQtyStr, setOverrideImportQtyStr] = useState<string>("");
  const [overrideFreightStr, setOverrideFreightStr] = useState<string>("");
  const [overrideDutyStr, setOverrideDutyStr] = useState<string>("");
  const [overrideOtherCostStr, setOverrideOtherCostStr] = useState<string>("0");
  const [overrideEfficiencyStr, setOverrideEfficiencyStr] = useState<string>("");
  const [allowMultiContainer, setAllowMultiContainer] = useState<boolean>(false);

  // Scenario target margins (default Owner-approved 30% / 60%)
  const [letustoTargetMarginPct, setLetustoTargetMarginPct] = useState<number>(globalSettings.letustoTargetMarginPct ?? 30);
  const [retailerTargetMarginPct, setRetailerTargetMarginPct] = useState<number>(globalSettings.retailerTargetMarginPct ?? 60);

  // Manual carton fallback when no product is selected or product lacks carton specs
  const [manualCartonPackQty, setManualCartonPackQty] = useState<string>("");
  const [manualCartonW, setManualCartonW] = useState<string>("");
  const [manualCartonD, setManualCartonD] = useState<string>("");
  const [manualCartonH, setManualCartonH] = useState<string>("");
  const [manualCartonWeightKg, setManualCartonWeightKg] = useState<string>("");
  const [manualPkgWeightG, setManualPkgWeightG] = useState<string>("");

  // Action Modals
  const [showApplyModal, setShowApplyModal] = useState(false);
  const [applyNote, setApplyNote] = useState("");
  const [applyOverwriteManual, setApplyOverwriteManual] = useState(false);
  const [applyBusy, setApplyBusy] = useState(false);
  const [applyFeedback, setApplyFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  const [showReviewModal, setShowReviewModal] = useState(false);
  const [reviewNotes, setReviewNotes] = useState("");
  const [reviewBusy, setReviewBusy] = useState(false);
  const [reviewFeedback, setReviewFeedback] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Load product-level overrides from Agent 1's catalog persistence whenever product changes
  useEffect(() => {
    let active = true;
    setApplyFeedback(null);
    setReviewFeedback(null);
    setApplyOverwriteManual(false);

    if (!selectedProduct?.id) {
      setProductEstimateRecord(null);
      setLegacyCatalogCost(null);
      return;
    }

    // Prefill carton fields from selected product
    setManualCartonPackQty(selectedProduct.carton_pack_qty ? String(selectedProduct.carton_pack_qty) : "");
    setManualCartonW(selectedProduct.carton_width ? String(selectedProduct.carton_width) : "");
    setManualCartonD(selectedProduct.carton_depth ? String(selectedProduct.carton_depth) : "");
    setManualCartonH(selectedProduct.carton_height ? String(selectedProduct.carton_height) : "");
    setManualCartonWeightKg(selectedProduct.carton_weight ? String(selectedProduct.carton_weight) : "");
    setManualPkgWeightG(selectedProduct.package_weight ? String(selectedProduct.package_weight) : "");

    getProductLandedCostEstimateAction(selectedProduct.id)
      .then((res) => {
        if (!active) return;
        setProductEstimateRecord(res.record);
        setLegacyCatalogCost(res.legacyManualCostUsd);
        if (res.record?.overrides.containerType) {
          setContainerType(res.record.overrides.containerType);
        } else {
          setContainerType(globalSettings.defaultContainerType || "40HQ");
        }
      })
      .catch(() => {
        if (active) {
          setProductEstimateRecord(null);
          setLegacyCatalogCost(null);
        }
      });

    return () => {
      active = false;
    };
  }, [selectedProduct?.id, globalSettings.defaultContainerType]);

  const parseOptNum = (s: string): number | null => {
    if (!s.trim()) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  };

  const logistics: ProductLogisticsInput = useMemo(
    () => ({
      packageWeightG: parseOptNum(manualPkgWeightG),
      cartonPackQty: parseOptNum(manualCartonPackQty),
      cartonWidthCm: parseOptNum(manualCartonW),
      cartonDepthCm: parseOptNum(manualCartonD),
      cartonHeightCm: parseOptNum(manualCartonH),
      cartonWeightKg: parseOptNum(manualCartonWeightKg),
    }),
    [manualPkgWeightG, manualCartonPackQty, manualCartonW, manualCartonD, manualCartonH, manualCartonWeightKg]
  );

  const scenarioOverrides: ProductLandedCostOverrides = useMemo(
    () => ({
      containerType,
      importQuantity: parseOptNum(overrideImportQtyStr),
      logisticsCostUsd: parseOptNum(overrideFreightStr),
      dutyRatePct: parseOptNum(overrideDutyStr),
      otherImportCostTotalUsd: parseOptNum(overrideOtherCostStr) ?? 0,
      loadingEfficiencyPct: parseOptNum(overrideEfficiencyStr),
      letustoTargetMarginPct,
      retailerTargetMarginPct,
    }),
    [
      containerType,
      overrideImportQtyStr,
      overrideFreightStr,
      overrideDutyStr,
      overrideOtherCostStr,
      overrideEfficiencyStr,
      letustoTargetMarginPct,
      retailerTargetMarginPct,
    ]
  );

  // Authoritative Ocean FCL calculation via Agent 1's shared engine
  const oceanResult = useMemo(() => {
    return calculateOceanFclLandedCost({
      fobUnitCostUsd: fobUnitCostUsd > 0 ? fobUnitCostUsd : null,
      logistics,
      globalSettings,
      productOverrides: productEstimateRecord?.overrides || null,
      scenarioOverrides,
      allowMultiContainer,
      purpose: "SIMULATED_SCENARIO",
    });
  }, [fobUnitCostUsd, logistics, globalSettings, productEstimateRecord, scenarioOverrides, allowMultiContainer]);

  useEffect(() => {
    onOceanResultChange(oceanResult, containerType);
  }, [oceanResult, containerType, onOceanResultChange]);

  const activeResult = shippingMethod === "OCEAN_FCL" ? oceanResult : expressResult;
  const activePricing = useMemo(() => {
    return calculateTargetMarginPricing({
      landedCostPerUnitUsd: activeResult?.isReady ? activeResult.breakdown?.landedCostPerUnitUsd ?? null : null,
      letustoTargetMarginPct,
      retailerTargetMarginPct,
    });
  }, [activeResult, letustoTargetMarginPct, retailerTargetMarginPct]);

  const comparison = useMemo(() => {
    return buildExpressVsOceanComparison({
      expressResult,
      oceanResult,
      letustoTargetMarginPct,
      retailerTargetMarginPct,
      expressQuoteSource: expressQuoteSourceLabel,
      expressQuoteDate,
    });
  }, [expressResult, oceanResult, letustoTargetMarginPct, retailerTargetMarginPct, expressQuoteSourceLabel, expressQuoteDate]);

  const catalogResolved = useMemo(
    () => resolveCatalogEstimateCost(productEstimateRecord, legacyCatalogCost),
    [productEstimateRecord, legacyCatalogCost]
  );

  const handleApplyToCatalog = async () => {
    if (!selectedProduct?.id || !activeResult?.isReady || !activeResult.breakdown) return;
    setApplyBusy(true);
    setApplyFeedback(null);
    try {
      const res = await applySimulationToCatalogAction({
        productId: selectedProduct.id,
        shippingMethod,
        simulatedLandedCostUsd: activeResult.breakdown.landedCostPerUnitUsd,
        calculationResult: activeResult,
        overrides: scenarioOverrides,
        sourceSimulationId: lastSavedCalculationId ?? null,
        overwriteManualMode: applyOverwriteManual,
        note: applyNote,
      });
      if (res.success) {
        setApplyFeedback({
          type: "success",
          text: "카탈로그 예상 원가(Planning Estimate)에 적용되었습니다. Trading 확정 원가 및 판매가는 변경되지 않았습니다.",
        });
        const refreshed = await getProductLandedCostEstimateAction(selectedProduct.id);
        setProductEstimateRecord(refreshed.record);
        setShowApplyModal(false);
      } else {
        setApplyFeedback({ type: "error", text: res.error || "카탈로그 적용에 실패했습니다." });
      }
    } catch (e: any) {
      setApplyFeedback({ type: "error", text: e?.message || "카탈로그 적용 중 오류가 발생했습니다." });
    } finally {
      setApplyBusy(false);
    }
  };

  const handleSendToTradingReview = async () => {
    if (!selectedProduct?.id || !activeResult?.isReady || !activeResult.breakdown) return;
    setReviewBusy(true);
    setReviewFeedback(null);
    try {
      const res = await sendSimulationToTradingReviewAction({
        productId: selectedProduct.id,
        sourceType: "PRICING_SIMULATOR_SNAPSHOT",
        sourceCalculationId: lastSavedCalculationId ?? null,
        calculationResult: activeResult,
        proposedLandedCostUsd: activeResult.breakdown.landedCostPerUnitUsd,
        notes: reviewNotes,
      });
      if (res.success) {
        setReviewFeedback({
          type: "success",
          text: res.productIsTrading
            ? "Trading 검토 후보로 등록되었습니다. Trading Products > Price 탭에서 검토 및 확정할 수 있습니다."
            : "검토 후보로 저장되었습니다. (Trading Product는 자동 생성되지 않으며, 향후 전환 시 검토 후보로 연동됩니다.)",
        });
        setShowReviewModal(false);
        setReviewNotes("");
      } else {
        setReviewFeedback({ type: "error", text: res.error || "Trading 검토 전송에 실패했습니다." });
      }
    } catch (e: any) {
      setReviewFeedback({ type: "error", text: e?.message || "Trading 검토 전송 중 오류가 발생했습니다." });
    } finally {
      setReviewBusy(false);
    }
  };

  const cap = oceanResult.capacity;
  const utilizationPct =
    cap?.isValid && cap.estimatedUnits && oceanResult.breakdown?.importQuantity
      ? Math.min(100, (oceanResult.breakdown.importQuantity / (cap.estimatedUnits * (oceanResult.containerCount || 1))) * 100)
      : null;

  return (
    <div className="space-y-6">
      {/* Shipping Method Switcher */}
      <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm flex flex-col md:flex-row md:items-center md:justify-between gap-4">
        <div>
          <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-500 dark:text-zinc-400">
            Shipping Method (운송 방식 선택 · KSN-LANDED-COST-V1)
          </h3>
          <p className="text-xs text-zinc-500 dark:text-zinc-400 mt-1">
            Ocean FCL(20FT/40FT/40HQ) 또는 기존 Express Freight(TwoDay API) 중 선택하여 동일한 공유 엔진으로 Landed Cost를 시뮬레이션합니다.
          </p>
        </div>
        <div className="inline-flex rounded-xl border border-zinc-200 dark:border-zinc-700 p-1 bg-zinc-50 dark:bg-zinc-950">
          <button
            type="button"
            data-testid="shipping-method-ocean"
            onClick={() => onShippingMethodChange("OCEAN_FCL")}
            className={`px-4 py-2 rounded-lg text-xs font-bold transition cursor-pointer ${
              shippingMethod === "OCEAN_FCL"
                ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 shadow-xs"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            🚢 Ocean FCL (20FT / 40FT / 40HQ)
          </button>
          <button
            type="button"
            data-testid="shipping-method-express"
            onClick={() => onShippingMethodChange("EXPRESS_TWODAY")}
            className={`px-4 py-2 rounded-lg text-xs font-bold transition cursor-pointer ${
              shippingMethod === "EXPRESS_TWODAY"
                ? "bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 shadow-xs"
                : "text-zinc-600 dark:text-zinc-400 hover:text-zinc-900 dark:hover:text-white"
            }`}
          >
            ✈️ Express Freight (TwoDay API)
          </button>
        </div>
      </div>

      {/* Feedback Banners */}
      {applyFeedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold ${
            applyFeedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-800 dark:bg-emerald-950/30 dark:border-emerald-800 dark:text-emerald-300"
              : "bg-red-50 border-red-200 text-red-800 dark:bg-red-950/30 dark:border-red-800 dark:text-red-300"
          }`}
        >
          {applyFeedback.text}
        </div>
      )}
      {reviewFeedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-semibold ${
            reviewFeedback.type === "success"
              ? "bg-indigo-50 border-indigo-200 text-indigo-800 dark:bg-indigo-950/30 dark:border-indigo-800 dark:text-indigo-300"
              : "bg-red-50 border-red-200 text-red-800 dark:bg-red-950/30 dark:border-red-800 dark:text-red-300"
          }`}
        >
          {reviewFeedback.text}
        </div>
      )}

      {/* OCEAN FCL INPUTS & CAPACITY */}
      {shippingMethod === "OCEAN_FCL" && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* Master Carton Logistics */}
            <div className="bg-white dark:bg-zinc-900 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-2">
                <h4 className="text-xs font-bold text-zinc-700 dark:text-zinc-200 uppercase tracking-wider">
                  Master Carton Logistics (시나리오 임시 조정 가능)
                </h4>
                <span className="text-[10px] text-zinc-400">카탈로그 원본은 변경되지 않음</span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Carton Pack Qty (EA)</label>
                  <input
                    type="number"
                    min="1"
                    value={manualCartonPackQty}
                    onChange={(e) => setManualCartonPackQty(e.target.value)}
                    placeholder="e.g. 20"
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Carton Gross Wt (kg)</label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    value={manualCartonWeightKg}
                    onChange={(e) => setManualCartonWeightKg(e.target.value)}
                    placeholder="e.g. 12.5"
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Unit Pkg Wt (g)</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={manualPkgWeightG}
                    onChange={(e) => setManualPkgWeightG(e.target.value)}
                    placeholder="e.g. 500"
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Carton Width (cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    value={manualCartonW}
                    onChange={(e) => setManualCartonW(e.target.value)}
                    placeholder="cm"
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Carton Depth (cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    value={manualCartonD}
                    onChange={(e) => setManualCartonD(e.target.value)}
                    placeholder="cm"
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Carton Height (cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    value={manualCartonH}
                    onChange={(e) => setManualCartonH(e.target.value)}
                    placeholder="cm"
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                  />
                </div>
              </div>

              {cap?.derivedCartonCbm && (
                <div className="text-[11px] text-zinc-500 flex flex-wrap gap-4 pt-2 border-t border-zinc-100 dark:border-zinc-800">
                  <span>Derived Carton CBM: <strong className="text-zinc-900 dark:text-zinc-100">{cap.derivedCartonCbm.toFixed(4)} CBM</strong></span>
                  {cap.combinedPackageWeightKg !== null && (
                    <span>Combined Unit Weight: <strong className="text-zinc-900 dark:text-zinc-100">{cap.combinedPackageWeightKg.toFixed(2)} kg</strong></span>
                  )}
                </div>
              )}
            </div>

            {/* Ocean FCL Container & Scenario Overrides */}
            <div className="bg-white dark:bg-zinc-900 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-2">
                <h4 className="text-xs font-bold text-zinc-700 dark:text-zinc-200 uppercase tracking-wider">
                  Ocean FCL Container & Scenario Overrides
                </h4>
                <span className="text-[10px] text-zinc-400">Settings v{globalSettings.version}</span>
              </div>

              {/* Container Selector */}
              <div className="flex gap-2">
                {(["20FT", "40FT", "40HQ"] as ContainerType[]).map((ct) => {
                  const cfg = globalSettings.containers[ct];
                  return (
                    <button
                      key={ct}
                      type="button"
                      data-testid={`ocean-container-${ct}`}
                      onClick={() => setContainerType(ct)}
                      className={`flex-1 py-2 px-3 rounded-xl border text-xs font-bold transition cursor-pointer ${
                        containerType === ct
                          ? "border-zinc-900 bg-zinc-900 text-white dark:border-white dark:bg-white dark:text-zinc-900"
                          : "border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-800"
                      }`}
                    >
                      <div>{ct}</div>
                      <div className="text-[10px] font-normal opacity-80">
                        {cfg?.availableCargoCbm ?? "-"} CBM · {cfg?.totalLogisticsCostUsd != null ? `$${cfg.totalLogisticsCostUsd.toLocaleString()}` : "Not Configured"}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Import Qty Override (EA)</label>
                  <input
                    type="number"
                    min="1"
                    value={overrideImportQtyStr}
                    onChange={(e) => setOverrideImportQtyStr(e.target.value)}
                    placeholder={cap?.estimatedUnits ? `Auto: ${cap.estimatedUnits.toLocaleString()}` : "Auto (Full FCL)"}
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Container Freight Override ($)</label>
                  <input
                    type="number"
                    min="0"
                    step="100"
                    value={overrideFreightStr}
                    onChange={(e) => setOverrideFreightStr(e.target.value)}
                    placeholder={
                      globalSettings.containers[containerType]?.totalLogisticsCostUsd != null
                        ? `Global: $${globalSettings.containers[containerType].totalLogisticsCostUsd}`
                        : "Not Configured"
                    }
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Estimated Duty Override (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="99.9"
                    step="0.5"
                    value={overrideDutyStr}
                    onChange={(e) => setOverrideDutyStr(e.target.value)}
                    placeholder={`Global: ${globalSettings.defaultDutyRatePct}%`}
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Other Import Costs ($)</label>
                  <input
                    type="number"
                    min="0"
                    step="10"
                    value={overrideOtherCostStr}
                    onChange={(e) => setOverrideOtherCostStr(e.target.value)}
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Loading Efficiency (%)</label>
                  <input
                    type="number"
                    min="1"
                    max="100"
                    step="1"
                    value={overrideEfficiencyStr}
                    onChange={(e) => setOverrideEfficiencyStr(e.target.value)}
                    placeholder={`Global: ${globalSettings.containers[containerType]?.loadingEfficiencyPct ?? 100}%`}
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex items-center gap-2 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allowMultiContainer}
                      onChange={(e) => setAllowMultiContainer(e.target.checked)}
                      className="rounded border-zinc-300"
                    />
                    Multi-Container 허용
                  </label>
                </div>
              </div>
            </div>
          </div>

          {/* Capacity & Validation Summary */}
          <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-4">
            <h4 className="text-xs font-bold text-zinc-700 dark:text-zinc-200 uppercase tracking-wider">
              Container Capacity Analysis ({containerType})
            </h4>

            {oceanResult.issues.length > 0 && (
              <div className="space-y-2">
                {oceanResult.issues.map((issue, idx) => (
                  <div
                    key={`${issue.code}-${idx}`}
                    className={`p-3 rounded-xl border text-xs ${
                      issue.severity === "ERROR"
                        ? "bg-red-50 border-red-200 text-red-800 dark:bg-red-950/30 dark:border-red-800 dark:text-red-300"
                        : "bg-amber-50 border-amber-200 text-amber-800 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-300"
                    }`}
                  >
                    <span className="font-bold mr-2">[{issue.severity} · {issue.code}]</span>
                    <span>{issue.message}</span>
                  </div>
                ))}
              </div>
            )}

            {cap && (
              <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-5 gap-3 text-xs">
                <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <div className="text-[10px] text-zinc-400 uppercase font-bold">Max Est. Cartons</div>
                  <div className="text-lg font-black text-zinc-900 dark:text-white mt-0.5">
                    {cap.estimatedCartons !== null ? cap.estimatedCartons.toLocaleString() : "—"}
                  </div>
                  <div className="text-[10px] text-zinc-500">Limit: {cap.limitingFactor}</div>
                </div>
                <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <div className="text-[10px] text-zinc-400 uppercase font-bold">Max Est. Units</div>
                  <div className="text-lg font-black text-zinc-900 dark:text-white mt-0.5">
                    {cap.estimatedUnits !== null ? cap.estimatedUnits.toLocaleString() : "—"}
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    Vol: {cap.volumeLimitedCartons ?? "—"} / Wt: {cap.weightLimitedCartons ?? "—"} ctns
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <div className="text-[10px] text-zinc-400 uppercase font-bold">Selected Qty / Containers</div>
                  <div className="text-lg font-black text-indigo-600 dark:text-indigo-400 mt-0.5">
                    {oceanResult.breakdown?.importQuantity?.toLocaleString() ?? oceanResult.resolvedInputs.importQuantity.value?.toLocaleString() ?? "—"} EA
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    {oceanResult.containerCount ?? "—"} × {containerType}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <div className="text-[10px] text-zinc-400 uppercase font-bold">Capacity Utilization</div>
                  <div className="text-lg font-black text-zinc-900 dark:text-white mt-0.5">
                    {utilizationPct !== null ? `${utilizationPct.toFixed(1)}%` : "—"}
                  </div>
                  <div className="text-[10px] text-zinc-500">Eff: {cap.loadingEfficiencyPct}%</div>
                </div>
                <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <div className="text-[10px] text-zinc-400 uppercase font-bold">Est. Cargo Vol / Wt</div>
                  <div className="text-sm font-black text-zinc-900 dark:text-white mt-1">
                    {cap.estimatedTotalCbm !== null ? `${cap.estimatedTotalCbm.toFixed(2)} CBM` : "—"}
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    {cap.estimatedTotalWeightKg !== null ? `${cap.estimatedTotalWeightKg.toLocaleString()} kg` : "—"}
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* AUTHORITATIVE COST BREAKDOWN & RECOMMENDED TARGET PRICING (SHARED ENGINE) */}
      <div className="bg-white dark:bg-zinc-900 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-zinc-100 dark:border-zinc-800 pb-3">
          <div>
            <h4 className="text-xs font-bold text-zinc-900 dark:text-white uppercase tracking-wider">
              Authoritative Landed Cost Breakdown ({shippingMethod === "OCEAN_FCL" ? `Ocean FCL · ${containerType}` : "Express Freight · TwoDay"})
            </h4>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
              공유 Landed Cost 엔진 산출 결과 (목표 마진 기준: Letusto {letustoTargetMarginPct}% / Retailer {retailerTargetMarginPct}%)
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5 text-[11px] bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 py-1">
              <span className="text-zinc-500">Letusto %</span>
              <input
                type="number"
                min="0"
                max="99"
                step="1"
                value={letustoTargetMarginPct}
                onChange={(e) => setLetustoTargetMarginPct(Number(e.target.value) || 0)}
                className="w-12 text-right font-bold bg-transparent focus:outline-none"
              />
              <span className="text-zinc-300">|</span>
              <span className="text-zinc-500">Retailer %</span>
              <input
                type="number"
                min="0"
                max="99"
                step="1"
                value={retailerTargetMarginPct}
                onChange={(e) => setRetailerTargetMarginPct(Number(e.target.value) || 0)}
                className="w-12 text-right font-bold bg-transparent focus:outline-none"
              />
            </div>
          </div>
        </div>

        {activeResult?.isReady && activeResult.breakdown ? (
          <>
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800">
                <div className="text-[10px] font-bold uppercase text-indigo-600 dark:text-indigo-400">Landed Cost / Unit</div>
                <div className="text-2xl font-black text-indigo-900 dark:text-indigo-100 mt-1" data-testid="sim-landed-cost-unit">
                  ${activeResult.breakdown.landedCostPerUnitUsd.toFixed(2)}
                </div>
                <div className="text-[10px] text-indigo-700/80 dark:text-indigo-300/80 mt-0.5">
                  Exact: ${activeResult.breakdown.landedCostPerUnitUsd.toFixed(4)}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                <div className="text-[10px] font-bold uppercase text-zinc-500">Import Cost / Unit</div>
                <div className="text-2xl font-black text-zinc-900 dark:text-white mt-1">
                  ${activeResult.breakdown.importCostPerUnitUsd.toFixed(2)}
                </div>
                <div className="text-[10px] text-zinc-500 mt-0.5">
                  Freight ${activeResult.breakdown.logisticsPerUnitUsd.toFixed(2)} + Duty ${activeResult.breakdown.dutyPerUnitUsd.toFixed(2)}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400">
                  Rec. Wholesale ({letustoTargetMarginPct}% GM)
                </div>
                <div className="text-2xl font-black text-emerald-900 dark:text-emerald-100 mt-1" data-testid="sim-rec-wholesale">
                  {activePricing.recommendedWholesaleUsd !== null ? `$${activePricing.recommendedWholesaleUsd.toFixed(2)}` : "—"}
                </div>
                <div className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80 mt-0.5">
                  Actual GM: {activePricing.recommendedLetustoActualMarginPct?.toFixed(1) ?? "—"}%
                </div>
              </div>
              <div className="p-4 rounded-xl bg-sky-50/70 dark:bg-sky-950/30 border border-sky-200 dark:border-sky-800">
                <div className="text-[10px] font-bold uppercase text-sky-700 dark:text-sky-400">
                  Rec. SRP ({retailerTargetMarginPct}% GM)
                </div>
                <div className="text-2xl font-black text-sky-900 dark:text-sky-100 mt-1" data-testid="sim-rec-srp">
                  {activePricing.recommendedSrpUsd !== null ? `$${activePricing.recommendedSrpUsd.toFixed(2)}` : "—"}
                </div>
                <div className="text-[10px] text-sky-700/80 dark:text-sky-300/80 mt-0.5">
                  Retailer GM: {activePricing.recommendedRetailerActualMarginPct?.toFixed(1) ?? "—"}%
                </div>
              </div>
            </div>

            {/* Detailed Line Items with Provenance Badges */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 space-y-2">
                <div className="font-bold text-zinc-700 dark:text-zinc-200 pb-1 border-b border-zinc-100 dark:border-zinc-800">
                  Total Shipment Breakdown
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">FOB / Unit</span>
                  <span className="font-mono font-bold">${activeResult.breakdown.fobUnitCostUsd.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Import Quantity</span>
                  <span className="font-mono font-bold">{activeResult.breakdown.importQuantity.toLocaleString()} EA</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Total Merchandise Cost</span>
                  <span className="font-mono font-bold">${activeResult.breakdown.totalProductCostUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-zinc-500">Total Logistics Cost</span>
                  <span className="flex items-center gap-1.5">
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${sourceBadgeLabel(activeResult.resolvedInputs.logisticsCostPerContainerUsd?.source).cls}`}>
                      {sourceBadgeLabel(activeResult.resolvedInputs.logisticsCostPerContainerUsd?.source).label}
                    </span>
                    <span className="font-mono font-bold">${activeResult.breakdown.totalLogisticsCostUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-zinc-500">Estimated Customs Value ({activeResult.dutyEstimationBasis})</span>
                  <span className="font-mono">${activeResult.breakdown.estimatedCustomsValueUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-zinc-500">Estimated Duty Total ({activeResult.resolvedInputs.dutyRatePct.value}%)</span>
                  <span className="flex items-center gap-1.5">
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${sourceBadgeLabel(activeResult.resolvedInputs.dutyRatePct.source).cls}`}>
                      {sourceBadgeLabel(activeResult.resolvedInputs.dutyRatePct.source).label}
                    </span>
                    <span className="font-mono font-bold">${activeResult.breakdown.estimatedDutyTotalUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Other Import Costs</span>
                  <span className="font-mono">${activeResult.breakdown.otherImportCostTotalUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-zinc-100 dark:border-zinc-800 font-bold">
                  <span>Total Import Cost</span>
                  <span className="font-mono">${activeResult.breakdown.totalImportCostUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between font-black text-indigo-700 dark:text-indigo-300">
                  <span>Total Landed Cost</span>
                  <span className="font-mono">
                    ${(activeResult.breakdown.totalProductCostUsd + activeResult.breakdown.totalImportCostUsd).toLocaleString("en-US", { minimumFractionDigits: 2 })}
                  </span>
                </div>
              </div>

              <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 space-y-2 flex flex-col justify-between">
                <div className="space-y-2">
                  <div className="font-bold text-zinc-700 dark:text-zinc-200 pb-1 border-b border-zinc-100 dark:border-zinc-800">
                    Per-Unit Cost Breakdown
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">FOB / Unit</span>
                    <span className="font-mono">${activeResult.breakdown.fobUnitCostUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Logistics Cost / Unit</span>
                    <span className="font-mono">${activeResult.breakdown.logisticsPerUnitUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Estimated Duty / Unit</span>
                    <span className="font-mono">${activeResult.breakdown.dutyPerUnitUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Other Import Cost / Unit</span>
                    <span className="font-mono">${activeResult.breakdown.otherImportCostPerUnitUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-zinc-100 dark:border-zinc-800 font-bold">
                    <span>Import Cost / Unit</span>
                    <span className="font-mono">${activeResult.breakdown.importCostPerUnitUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between font-black text-indigo-700 dark:text-indigo-300">
                    <span>Landed Cost / Unit</span>
                    <span className="font-mono">${activeResult.breakdown.landedCostPerUnitUsd.toFixed(4)}</span>
                  </div>
                </div>

                {/* Action Buttons: Save, Apply to Catalog, Send to Trading Review */}
                <div className="pt-4 border-t border-zinc-100 dark:border-zinc-800 flex flex-wrap gap-2">
                  <button
                    type="button"
                    data-testid="sim-save-calculation-btn"
                    onClick={onRequestSaveModal}
                    className="px-3.5 py-2 rounded-lg bg-zinc-900 text-white dark:bg-white dark:text-zinc-900 text-xs font-bold hover:opacity-90 transition cursor-pointer"
                  >
                    💾 Save Calculation
                  </button>
                  <button
                    type="button"
                    data-testid="sim-apply-to-catalog-btn"
                    disabled={!selectedProduct?.id}
                    onClick={() => {
                      setApplyFeedback(null);
                      setShowApplyModal(true);
                    }}
                    className="px-3.5 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-40 transition cursor-pointer"
                    title={!selectedProduct?.id ? "먼저 상단에서 상품을 선택해 주세요." : "카탈로그 예상 원가에 적용"}
                  >
                    📦 Apply to Catalog
                  </button>
                  <button
                    type="button"
                    data-testid="sim-send-to-trading-btn"
                    disabled={!selectedProduct?.id}
                    onClick={() => {
                      setReviewFeedback(null);
                      setShowReviewModal(true);
                    }}
                    className="px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-40 transition cursor-pointer"
                    title={!selectedProduct?.id ? "먼저 상단에서 상품을 선택해 주세요." : "Trading 원가 검토 후보로 전송"}
                  >
                    📋 Send to Trading Review
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-dashed border-zinc-300 dark:border-zinc-700 text-xs text-zinc-500 text-center">
            필수 입력값(FOB, 마스터 카톤 물류 스펙, 컨테이너 운임 또는 Express 견적)을 충족하면 Landed Cost 및 권장 가격이 자동 산출됩니다.
          </div>
        )}
      </div>

      {/* SECTION 8: EXPRESS VS OCEAN COMPARISON */}
      <div className="bg-white dark:bg-zinc-900 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-zinc-100 dark:border-zinc-800 pb-2">
          <h4 className="text-xs font-bold text-zinc-900 dark:text-white uppercase tracking-wider">
            Express vs Ocean FCL Comparison (운송 방식 비교)
          </h4>
          {comparison.lowerCostMethod && comparison.unitSavingsUsd !== null && (
            <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
              {comparison.lowerCostMethod === "OCEAN_FCL" ? "Ocean FCL" : "Express"} 단가 절감: -${comparison.unitSavingsUsd.toFixed(2)}/EA (-{comparison.unitSavingsPct?.toFixed(1)}%)
            </span>
          )}
        </div>

        {!comparison.isPureShippingMethodComparison && (
          <div className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300">
            <div className="font-bold mb-1">⚠️ 비교 전제 조건 차이 알림 (순수 운송 방식 단독 비교 아님)</div>
            <ul className="list-disc pl-4 space-y-0.5">
              {comparison.assumptionDifferences.map((d, i) => (
                <li key={i}>{d}</li>
              ))}
            </ul>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead>
              <tr className="border-b border-zinc-200 dark:border-zinc-800 text-[10px] uppercase text-zinc-400">
                <th className="py-2 pr-3">Method</th>
                <th className="py-2 px-2 text-right">Qty</th>
                <th className="py-2 px-2 text-right">FOB/EA</th>
                <th className="py-2 px-2 text-right">Freight/EA</th>
                <th className="py-2 px-2 text-right">Duty/EA</th>
                <th className="py-2 px-2 text-right">Other/EA</th>
                <th className="py-2 px-2 text-right">Landed/EA</th>
                <th className="py-2 px-2 text-right">Rec. Wholesale</th>
                <th className="py-2 px-2 text-right">Rec. SRP</th>
                <th className="py-2 pl-2">Source / Date</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-zinc-100 dark:divide-zinc-800">
              {[comparison.ocean, comparison.express].filter(Boolean).map((row) => (
                <tr key={row!.method} className={row!.method === shippingMethod ? "bg-indigo-50/40 dark:bg-indigo-950/20" : ""}>
                  <td className="py-2.5 pr-3 font-bold text-zinc-900 dark:text-zinc-100">{row!.label}</td>
                  <td className="py-2.5 px-2 text-right font-mono">{row!.importQuantity?.toLocaleString() ?? "—"}</td>
                  <td className="py-2.5 px-2 text-right font-mono">{row!.fobPerUnitUsd !== null ? `$${row!.fobPerUnitUsd.toFixed(2)}` : "—"}</td>
                  <td className="py-2.5 px-2 text-right font-mono">{row!.freightPerUnitUsd !== null ? `$${row!.freightPerUnitUsd.toFixed(2)}` : "—"}</td>
                  <td className="py-2.5 px-2 text-right font-mono">{row!.dutyPerUnitUsd !== null ? `$${row!.dutyPerUnitUsd.toFixed(2)}` : "—"}</td>
                  <td className="py-2.5 px-2 text-right font-mono">{row!.otherPerUnitUsd !== null ? `$${row!.otherPerUnitUsd.toFixed(2)}` : "—"}</td>
                  <td className="py-2.5 px-2 text-right font-mono font-black text-indigo-700 dark:text-indigo-300">
                    {row!.landedCostPerUnitUsd !== null ? `$${row!.landedCostPerUnitUsd.toFixed(2)}` : "Not Ready"}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono font-bold text-emerald-700 dark:text-emerald-300">
                    {row!.recommendedWholesaleUsd !== null ? `$${row!.recommendedWholesaleUsd.toFixed(2)}` : "—"}
                  </td>
                  <td className="py-2.5 px-2 text-right font-mono font-bold text-sky-700 dark:text-sky-300">
                    {row!.recommendedSrpUsd !== null ? `$${row!.recommendedSrpUsd.toFixed(2)}` : "—"}
                  </td>
                  <td className="py-2.5 pl-2 text-[11px] text-zinc-500">
                    {row!.quoteSource} {row!.quoteDate ? `(${row!.quoteDate})` : ""}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* APPLY TO CATALOG CONFIRMATION MODAL */}
      {showApplyModal && selectedProduct && activeResult?.isReady && activeResult.breakdown && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <h3 className="text-sm font-bold text-zinc-900 dark:text-white">Apply to Product Catalog (예상 원가 적용 확인)</h3>
            <p className="text-xs text-zinc-500">
              대상 상품: <strong className="text-zinc-900 dark:text-white">{selectedProduct.name}</strong>
            </p>

            <div className="grid grid-cols-2 gap-3 text-xs p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
              <div>
                <div className="text-[10px] text-zinc-400">Current Catalog Estimate</div>
                <div className="text-base font-bold mt-0.5">
                  {catalogResolved.costUsd !== null ? `$${catalogResolved.costUsd.toFixed(2)}` : "Not Available"}
                </div>
                <div className="text-[10px] text-zinc-500">{catalogResolved.label}</div>
              </div>
              <div>
                <div className="text-[10px] text-zinc-400">Selected Simulated Cost</div>
                <div className="text-base font-black text-emerald-600 mt-0.5">
                  ${activeResult.breakdown.landedCostPerUnitUsd.toFixed(2)}
                </div>
                {catalogResolved.costUsd !== null && (
                  <div className="text-[10px] text-zinc-500">
                    Delta: {(activeResult.breakdown.landedCostPerUnitUsd - catalogResolved.costUsd >= 0 ? "+" : "")}
                    ${(activeResult.breakdown.landedCostPerUnitUsd - catalogResolved.costUsd).toFixed(2)} (
                    {(((activeResult.breakdown.landedCostPerUnitUsd - catalogResolved.costUsd) / catalogResolved.costUsd) * 100).toFixed(1)}%)
                  </div>
                )}
              </div>
            </div>

            <div className="text-[11px] space-y-1 text-zinc-600 dark:text-zinc-400">
              <div>✅ <strong>업데이트 항목</strong>: Catalog Planning Landed Cost (`product_landed_cost_estimates`), 계산 스냅샷, 시뮬레이션 출처</div>
              <div>🔒 <strong>유지(미변경) 항목</strong>: 공급사 FOB/물류 마스터, Trading 확정 운영 원가, 도매가/MAP/SRP/리테일러 허브 가격</div>
            </div>

            {productEstimateRecord?.estimationMode === "MANUAL" && (
              <label className="flex items-start gap-2 p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={applyOverwriteManual}
                  onChange={(e) => setApplyOverwriteManual(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  현재 카탈로그는 수동 예상 원가(${productEstimateRecord.manualLandedCostUsd?.toFixed(2)}) 모드입니다. 이 시뮬레이션 결과로 카탈로그 예상 원가 출처를 전환하는 것에 명시적으로 동의합니다.
                </span>
              </label>
            )}

            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">메모 (선택)</label>
              <input
                type="text"
                value={applyNote}
                onChange={(e) => setApplyNote(e.target.value)}
                placeholder="적용 사유 또는 시나리오 메모"
                className="w-full px-3 py-2 text-xs border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowApplyModal(false)}
                className="px-3.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 text-xs font-semibold cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                data-testid="confirm-apply-catalog-btn"
                disabled={applyBusy || (productEstimateRecord?.estimationMode === "MANUAL" && !applyOverwriteManual)}
                onClick={handleApplyToCatalog}
                className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 disabled:opacity-50 cursor-pointer"
              >
                {applyBusy ? "적용 중..." : "카탈로그에 적용 확정"}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* SEND TO TRADING REVIEW MODAL */}
      {showReviewModal && selectedProduct && activeResult?.isReady && activeResult.breakdown && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 max-w-lg w-full p-6 space-y-4 shadow-xl">
            <h3 className="text-sm font-bold text-zinc-900 dark:text-white">Send to Trading Review (운영 원가 검토 후보 전송)</h3>
            <p className="text-xs text-zinc-500">
              대상 상품: <strong className="text-zinc-900 dark:text-white">{selectedProduct.name}</strong> · 제안 원가:{" "}
              <strong className="text-indigo-600">${activeResult.breakdown.landedCostPerUnitUsd.toFixed(2)}/EA</strong>
            </p>
            <div className="p-3 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800 text-[11px] text-indigo-800 dark:text-indigo-300 space-y-1">
              <div>• 이 작업은 <strong>검토 후보(Pending Review Candidate)</strong>만 생성합니다.</div>
              <div>• Trading 운영 원가를 즉시 확정하거나 판매가(Wholesale/MAP/SRP)를 변경하지 않습니다.</div>
              <div>• Trading Product가 아직 없는 경우 자동 생성하지 않고 검토 후보를 보관합니다.</div>
            </div>
            <div>
              <label className="block text-[11px] text-zinc-500 mb-1">검토 요청 메모</label>
              <textarea
                rows={3}
                value={reviewNotes}
                onChange={(e) => setReviewNotes(e.target.value)}
                placeholder="예: 40HQ 기준 최신 운임 시뮬레이션 결과 — 운영 원가 반영 검토 요청"
                className="w-full px-3 py-2 text-xs border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowReviewModal(false)}
                className="px-3.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 text-xs font-semibold cursor-pointer"
              >
                취소
              </button>
              <button
                type="button"
                data-testid="confirm-send-trading-review-btn"
                disabled={reviewBusy}
                onClick={handleSendToTradingReview}
                className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-50 cursor-pointer"
              >
                {reviewBusy ? "전송 중..." : "검토 후보 전송"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
