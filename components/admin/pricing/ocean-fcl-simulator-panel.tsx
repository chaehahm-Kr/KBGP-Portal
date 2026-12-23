"use client";

import React, { useMemo, useState, useEffect, useRef } from "react";
import {
  calculateOceanFclLandedCost,
  calculateTargetMarginPricing,
  type ContainerType,
  type GlobalImportCostSettings,
  type LandedCostCalculationResult,
  type ProductLandedCostEstimateRecord,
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
import {
  buildSimulationSnapshotFromProduct,
  buildStandaloneSimulationSnapshot,
  evaluateProvisionalStatus,
  extractEngineInputsFromSnapshot,
  restoreSimulationSnapshotFromSaved,
  type CatalogProductForSimulator,
  type EditableSimulationSnapshot,
} from "@/lib/landed-cost-v1/simulator-snapshot";

interface OceanFclSimulatorPanelProps {
  shippingMethod: ShippingMethodId;
  onShippingMethodChange: (method: ShippingMethodId) => void;
  globalSettings: GlobalImportCostSettings;
  products: CatalogProductForSimulator[];
  selectedProductId: string;
  onSelectProductId: (id: string) => void;
  fobUnitCostUsd: number;
  onSyncFobToCalculator?: (fob: number) => void;
  expressResult: LandedCostCalculationResult | null;
  expressQuoteSourceLabel: string;
  expressQuoteDate: string | null;
  savedFormToRestore?: any | null;
  onOceanResultChange: (
    res: LandedCostCalculationResult | null,
    containerType: ContainerType,
    editableSnapshot: EditableSimulationSnapshot
  ) => void;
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
  products,
  selectedProductId,
  onSelectProductId,
  fobUnitCostUsd,
  onSyncFobToCalculator,
  expressResult,
  expressQuoteSourceLabel,
  expressQuoteDate,
  savedFormToRestore,
  onOceanResultChange,
  onRequestSaveModal,
  lastSavedCalculationId,
}: OceanFclSimulatorPanelProps) {
  const selectedProduct = useMemo(
    () => products.find((p) => p.id === selectedProductId) || null,
    [products, selectedProductId]
  );

  // Independent Editable Simulation Snapshot (NEVER mutates Catalog/Trading/Prices; NO silent re-sync!)
  const [snapshot, setSnapshot] = useState<EditableSimulationSnapshot>(() =>
    buildStandaloneSimulationSnapshot(globalSettings)
  );
  const [productEstimateRecord, setProductEstimateRecord] = useState<ProductLandedCostEstimateRecord | null>(null);
  const [legacyCatalogCost, setLegacyCatalogCost] = useState<number | null>(null);
  const [loadingProductCopy, setLoadingProductCopy] = useState<boolean>(false);

  // Track last explicitly copied productId so we NEVER silently re-sync after user edits
  const lastCopiedProductIdRef = useRef<string | null>(null);

  // Explicit Reload Warning Modal
  const [showReloadConfirm, setShowReloadConfirm] = useState<boolean>(false);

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

  // Helper to update editable snapshot fields & mark isDirty=true
  const updateSnapshotField = <K extends keyof EditableSimulationSnapshot>(
    key: K,
    value: EditableSimulationSnapshot[K]
  ) => {
    setSnapshot((prev) => ({
      ...prev,
      [key]: value,
      isDirty: true,
    }));
  };

  // Explicit copy from Catalog product into isolated editable snapshot
  const copyFromCatalogProduct = async (prod: CatalogProductForSimulator) => {
    setLoadingProductCopy(true);
    setApplyFeedback(null);
    setReviewFeedback(null);
    setApplyOverwriteManual(false);
    try {
      const res = await getProductLandedCostEstimateAction(prod.id);
      setProductEstimateRecord(res.record);
      setLegacyCatalogCost(res.legacyManualCostUsd);
      const copied = buildSimulationSnapshotFromProduct(prod, res.record, globalSettings);
      setSnapshot(copied);
      lastCopiedProductIdRef.current = prod.id;
      if (copied.shippingMethod !== shippingMethod) {
        onShippingMethodChange(copied.shippingMethod);
      }
      const fobNum = Number(copied.fobUnitCostUsdStr);
      if (onSyncFobToCalculator && Number.isFinite(fobNum) && fobNum > 0) {
        onSyncFobToCalculator(fobNum);
      }
    } catch {
      const copied = buildSimulationSnapshotFromProduct(prod, null, globalSettings);
      setSnapshot(copied);
      lastCopiedProductIdRef.current = prod.id;
    } finally {
      setLoadingProductCopy(false);
    }
  };

  // Copy ONLY when user selects a DIFFERENT product (never silently re-syncs an already-copied product!)
  useEffect(() => {
    if (!selectedProduct) {
      if (lastCopiedProductIdRef.current !== null) {
        lastCopiedProductIdRef.current = null;
        setProductEstimateRecord(null);
        setLegacyCatalogCost(null);
      }
      return;
    }
    if (lastCopiedProductIdRef.current === selectedProduct.id) {
      return; // NO silent re-sync!
    }
    void copyFromCatalogProduct(selectedProduct);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedProduct?.id]);

  // Restore saved calculation snapshot when loaded from Saved Calculations tab
  useEffect(() => {
    if (!savedFormToRestore) return;
    const restored = restoreSimulationSnapshotFromSaved(savedFormToRestore, globalSettings);
    setSnapshot(restored);
    if (restored.sourceProductId) {
      lastCopiedProductIdRef.current = restored.sourceProductId;
    }
    onShippingMethodChange(restored.shippingMethod);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedFormToRestore]);

  // Keep snapshot's shippingMethod synced when top toggle changes
  useEffect(() => {
    setSnapshot((prev) =>
      prev.shippingMethod === shippingMethod ? prev : { ...prev, shippingMethod }
    );
  }, [shippingMethod]);

  // Extract pure inputs for Agent 1's shared calculation engine (zero duplicated arithmetic!)
  const { fobUnitCostUsd: snapFob, logistics, scenarioOverrides } = useMemo(
    () => extractEngineInputsFromSnapshot(snapshot),
    [snapshot]
  );

  // Fall back to Calculator tab FOB only when standalone snapshot FOB input is empty
  const effectiveFobUsd =
    snapFob !== null && snapFob > 0
      ? snapFob
      : snapshot.sourceMode === "STANDALONE" && fobUnitCostUsd > 0
      ? fobUnitCostUsd
      : null;

  // Authoritative Ocean FCL calculation via Agent 1's shared engine
  // Note: productOverrides are already copied into snapshot's editable fields, so we pass them as scenarioOverrides
  // so editing or clearing a field in the simulation takes immediate effect without mutating Catalog!
  const oceanResult = useMemo(() => {
    return calculateOceanFclLandedCost({
      fobUnitCostUsd: effectiveFobUsd,
      logistics,
      globalSettings,
      productOverrides: null,
      scenarioOverrides,
      allowMultiContainer: snapshot.allowMultiContainer,
      purpose: "SIMULATED_SCENARIO",
    });
  }, [effectiveFobUsd, logistics, globalSettings, scenarioOverrides, snapshot.allowMultiContainer]);

  useEffect(() => {
    onOceanResultChange(oceanResult, snapshot.containerType, snapshot);
  }, [oceanResult, snapshot, onOceanResultChange]);

  const activeResult = shippingMethod === "OCEAN_FCL" ? oceanResult : expressResult;
  const displayBreakdown = activeResult?.breakdown ?? activeResult?.provisionalBreakdown ?? null;
  const isProvisionalPreview = Boolean(!activeResult?.isReady && activeResult?.provisionalBreakdown);
  const provisional = useMemo(() => evaluateProvisionalStatus(activeResult), [activeResult]);

  const activePricing = useMemo(() => {
    return calculateTargetMarginPricing({
      landedCostPerUnitUsd: displayBreakdown?.landedCostPerUnitUsd ?? null,
      letustoTargetMarginPct: snapshot.letustoTargetMarginPct,
      retailerTargetMarginPct: snapshot.retailerTargetMarginPct,
      existingWholesaleUsd: snapshot.referenceCurrentWholesaleUsd,
      existingSrpUsd: snapshot.referenceCurrentSrpUsd,
    });
  }, [
    displayBreakdown,
    snapshot.letustoTargetMarginPct,
    snapshot.retailerTargetMarginPct,
    snapshot.referenceCurrentWholesaleUsd,
    snapshot.referenceCurrentSrpUsd,
  ]);

  const comparison = useMemo(() => {
    return buildExpressVsOceanComparison({
      expressResult,
      oceanResult,
      letustoTargetMarginPct: snapshot.letustoTargetMarginPct,
      retailerTargetMarginPct: snapshot.retailerTargetMarginPct,
      expressQuoteSource: expressQuoteSourceLabel,
      expressQuoteDate,
    });
  }, [
    expressResult,
    oceanResult,
    snapshot.letustoTargetMarginPct,
    snapshot.retailerTargetMarginPct,
    expressQuoteSourceLabel,
    expressQuoteDate,
  ]);

  const catalogResolved = useMemo(
    () => resolveCatalogEstimateCost(productEstimateRecord, legacyCatalogCost),
    [productEstimateRecord, legacyCatalogCost]
  );

  const handleRequestReload = () => {
    if (!selectedProduct) return;
    if (snapshot.isDirty) {
      setShowReloadConfirm(true);
    } else {
      void copyFromCatalogProduct(selectedProduct);
    }
  };

  const handleConfirmReload = () => {
    setShowReloadConfirm(false);
    if (selectedProduct) {
      void copyFromCatalogProduct(selectedProduct);
    }
  };

  const handleSwitchStandalone = () => {
    lastCopiedProductIdRef.current = null;
    onSelectProductId("");
    setProductEstimateRecord(null);
    setLegacyCatalogCost(null);
    setSnapshot(buildStandaloneSimulationSnapshot(globalSettings));
  };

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
    if (!selectedProduct?.id || !activeResult?.isReady || !activeResult.breakdown || provisional.blocksOperationalConfirmation) {
      return;
    }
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
  const maxCapacityUnits = cap?.estimatedUnits ?? null;
  const plannedQtyEffective =
    (oceanResult.breakdown ?? oceanResult.provisionalBreakdown)?.importQuantity ??
    oceanResult.resolvedInputs.importQuantity.value ??
    null;
  const isManualQtyActive = snapshot.plannedImportQtyStr.trim().length > 0;
  const utilizationPct =
    maxCapacityUnits && plannedQtyEffective
      ? Math.min(100, (plannedQtyEffective / (maxCapacityUnits * (oceanResult.containerCount || 1))) * 100)
      : null;

  return (
    <div className="space-y-6">
      {/* SECTION A: INDEPENDENT SIMULATOR SNAPSHOT HEADER & PRODUCT COPY CONTROL */}
      <div
        data-testid="independent-simulator-banner"
        className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-4"
      >
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
                Independent Landed Cost & Pricing Simulator (KSN-LC-002-R1)
              </h3>
              {snapshot.sourceMode === "STANDALONE" && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300">
                  Standalone (상품 미연결)
                </span>
              )}
              {snapshot.sourceMode === "CATALOG_COPY" && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                  Catalog Copy: {snapshot.sourceProductName} {snapshot.sourceProductSku ? `(${snapshot.sourceProductSku})` : ""}
                </span>
              )}
              {snapshot.sourceMode === "SAVED_SNAPSHOT" && (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-sky-100 text-sky-800 dark:bg-sky-950/60 dark:text-sky-300">
                  Restored Saved Snapshot
                </span>
              )}
              {snapshot.isDirty && (
                <span
                  data-testid="snapshot-edited-badge"
                  className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                >
                  Edited Snapshot (미동기화)
                </span>
              )}
              {provisional.isProvisional && (
                <span
                  data-testid="provisional-status-badge"
                  className="px-2 py-0.5 rounded-full text-[10px] font-black bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-400/50"
                >
                  PROVISIONAL
                </span>
              )}
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
              독립 시뮬레이터입니다. 상품 선택 시 스펙·오버라이드·목표 마진을 편집 가능한 스냅샷으로 복사하며, 편집 내용은 <strong>Product Catalog · Trading 원가 · 판매가를 변경하지 않습니다</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              data-testid="simulator-product-selector"
              value={selectedProductId}
              onChange={(e) => {
                const nextId = e.target.value;
                if (!nextId) {
                  handleSwitchStandalone();
                } else {
                  onSelectProductId(nextId);
                }
              }}
              className="px-3 py-2 text-xs border border-zinc-300 dark:border-zinc-700 rounded-xl bg-white dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 min-w-[220px]"
            >
              <option value="">-- Standalone (상품 선택 없이 시뮬레이션) --</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.letusto_sku ? `[${p.letusto_sku}] ` : ""}{p.name}
                </option>
              ))}
            </select>

            {selectedProduct && (
              <button
                type="button"
                data-testid="reload-from-catalog-btn"
                disabled={loadingProductCopy}
                onClick={handleRequestReload}
                className="px-3 py-2 rounded-xl border border-zinc-300 dark:border-zinc-700 text-xs font-bold text-zinc-700 dark:text-zinc-200 hover:bg-zinc-50 dark:hover:bg-zinc-800 cursor-pointer"
              >
                {loadingProductCopy ? "불러오는 중..." : "↻ Reload from Catalog"}
              </button>
            )}

            {snapshot.sourceMode !== "STANDALONE" && (
              <button
                type="button"
                data-testid="switch-standalone-btn"
                onClick={handleSwitchStandalone}
                className="px-3 py-2 rounded-xl border border-zinc-200 dark:border-zinc-800 text-xs font-semibold text-zinc-500 hover:text-zinc-900 dark:hover:text-white cursor-pointer"
              >
                독립 모드 전환
              </button>
            )}
          </div>
        </div>

        {/* Copied Overrides & Missing Fields Disclosure */}
        {(snapshot.copiedOverrideSummary.length > 0 || snapshot.missingFields.length > 0) && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-[11px] pt-2 border-t border-zinc-100 dark:border-zinc-800">
            {snapshot.copiedOverrideSummary.length > 0 && (
              <div className="p-2.5 rounded-xl bg-indigo-50/60 dark:bg-indigo-950/20 border border-indigo-200/70 dark:border-indigo-900">
                <div className="font-bold text-indigo-800 dark:text-indigo-300 mb-1">복사된 출처 / 오버라이드 (Snapshot Copy)</div>
                <div className="flex flex-wrap gap-1.5">
                  {snapshot.copiedOverrideSummary.map((item, idx) => (
                    <span key={idx} className="px-2 py-0.5 rounded bg-white/80 dark:bg-zinc-900 text-indigo-700 dark:text-indigo-300 font-medium">
                      {item}
                    </span>
                  ))}
                </div>
              </div>
            )}
            {snapshot.missingFields.length > 0 && (
              <div className="p-2.5 rounded-xl bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200/70 dark:border-amber-900">
                <div className="font-bold text-amber-800 dark:text-amber-300 mb-1">누락 또는 확인 필요 항목 (Missing / Inconsistent Fields)</div>
                <ul className="list-disc pl-4 space-y-0.5 text-amber-800/90 dark:text-amber-300/90">
                  {snapshot.missingFields.map((m, idx) => (
                    <li key={idx}>{m}</li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {/* Shipping Method Switcher */}
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 pt-2 border-t border-zinc-100 dark:border-zinc-800">
          <span className="text-xs font-bold text-zinc-600 dark:text-zinc-300">
            Shipping Method (운송 방식)
          </span>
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
            {/* Editable Product & Master Carton Copy */}
            <div className="bg-white dark:bg-zinc-900 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-2">
                <h4 className="text-xs font-bold text-zinc-700 dark:text-zinc-200 uppercase tracking-wider">
                  Editable Product & Master Carton Inputs (스냅샷 전용)
                </h4>
                <span className="text-[10px] text-zinc-400">카탈로그 원본 무변경</span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <label className="block text-[11px] font-semibold text-zinc-600 dark:text-zinc-300 mb-1">
                    FOB Unit Cost ($)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0.01"
                    data-testid="sim-fob-input"
                    value={snapshot.fobUnitCostUsdStr}
                    onChange={(e) => {
                      updateSnapshotField("fobUnitCostUsdStr", e.target.value);
                      const n = Number(e.target.value);
                      if (onSyncFobToCalculator && Number.isFinite(n) && n > 0) {
                        onSyncFobToCalculator(n);
                      }
                    }}
                    placeholder={fobUnitCostUsd > 0 ? `Calc: ${fobUnitCostUsd}` : "e.g. 4.80"}
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Carton Pack Qty (EA)</label>
                  <input
                    type="number"
                    min="1"
                    data-testid="sim-carton-qty-input"
                    value={snapshot.cartonPackQtyStr}
                    onChange={(e) => updateSnapshotField("cartonPackQtyStr", e.target.value)}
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
                    data-testid="sim-carton-weight-input"
                    value={snapshot.cartonWeightKgStr}
                    onChange={(e) => updateSnapshotField("cartonWeightKgStr", e.target.value)}
                    placeholder="e.g. 11"
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Carton Width (cm)</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    value={snapshot.cartonWidthCmStr}
                    onChange={(e) => updateSnapshotField("cartonWidthCmStr", e.target.value)}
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
                    value={snapshot.cartonDepthCmStr}
                    onChange={(e) => updateSnapshotField("cartonDepthCmStr", e.target.value)}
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
                    value={snapshot.cartonHeightCmStr}
                    onChange={(e) => updateSnapshotField("cartonHeightCmStr", e.target.value)}
                    placeholder="cm"
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Unit Pkg Wt (g)</label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={snapshot.packageWeightGStr}
                    onChange={(e) => updateSnapshotField("packageWeightGStr", e.target.value)}
                    placeholder="e.g. 500"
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

            {/* Ocean FCL Container, Planned Quantity & Scenario Overrides */}
            <div className="bg-white dark:bg-zinc-900 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-4">
              <div className="flex items-center justify-between border-b border-zinc-100 dark:border-zinc-800 pb-2">
                <h4 className="text-xs font-bold text-zinc-700 dark:text-zinc-200 uppercase tracking-wider">
                  Ocean FCL Container, Planned Qty & Assumptions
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
                      onClick={() => updateSnapshotField("containerType", ct)}
                      className={`flex-1 py-2 px-3 rounded-xl border text-xs font-bold transition cursor-pointer ${
                        snapshot.containerType === ct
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
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300">
                      Planned Import Qty (EA)
                    </label>
                    {isManualQtyActive && maxCapacityUnits && (
                      <button
                        type="button"
                        onClick={() => updateSnapshotField("plannedImportQtyStr", "")}
                        className="text-[9px] text-indigo-600 dark:text-indigo-400 underline cursor-pointer"
                      >
                        Max 사용
                      </button>
                    )}
                  </div>
                  <input
                    type="number"
                    min="1"
                    data-testid="sim-planned-qty-input"
                    value={snapshot.plannedImportQtyStr}
                    onChange={(e) => updateSnapshotField("plannedImportQtyStr", e.target.value)}
                    placeholder={maxCapacityUnits ? `Auto Max: ${maxCapacityUnits.toLocaleString()}` : "Auto (Max Capacity)"}
                    className="w-full px-3 py-2 border border-indigo-300 dark:border-indigo-700 rounded-lg bg-white dark:bg-zinc-950 text-right font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Container Freight ($)</label>
                  <input
                    type="number"
                    min="0"
                    step="100"
                    data-testid="sim-freight-input"
                    value={snapshot.containerFreightOverrideStr}
                    onChange={(e) => updateSnapshotField("containerFreightOverrideStr", e.target.value)}
                    placeholder={
                      globalSettings.containers[snapshot.containerType]?.totalLogisticsCostUsd != null
                        ? `Global: $${globalSettings.containers[snapshot.containerType].totalLogisticsCostUsd}`
                        : "Not Configured"
                    }
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right font-bold"
                  />
                </div>
                <div>
                  <label className="block text-[11px] text-zinc-500 mb-1">Estimated Duty (%)</label>
                  <input
                    type="number"
                    min="0"
                    max="99.9"
                    step="0.5"
                    data-testid="sim-duty-input"
                    value={snapshot.dutyRateOverrideStr}
                    onChange={(e) => updateSnapshotField("dutyRateOverrideStr", e.target.value)}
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
                    data-testid="sim-other-cost-input"
                    value={snapshot.otherImportCostTotalStr}
                    onChange={(e) => updateSnapshotField("otherImportCostTotalStr", e.target.value)}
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
                    value={snapshot.loadingEfficiencyOverrideStr}
                    onChange={(e) => updateSnapshotField("loadingEfficiencyOverrideStr", e.target.value)}
                    placeholder={`Global: ${globalSettings.containers[snapshot.containerType]?.loadingEfficiencyPct ?? 100}%`}
                    className="w-full px-3 py-2 border border-zinc-300 dark:border-zinc-700 rounded-lg bg-white dark:bg-zinc-950 text-right"
                  />
                </div>
                <div className="flex items-end pb-1">
                  <label className="inline-flex items-center gap-2 text-[11px] font-semibold text-zinc-700 dark:text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={snapshot.allowMultiContainer}
                      onChange={(e) => updateSnapshotField("allowMultiContainer", e.target.checked)}
                      className="rounded border-zinc-300"
                    />
                    Multi-Container 허용
                  </label>
                </div>
              </div>
            </div>
          </div>

          {/* SECTION C: MAX CAPACITY VS PLANNED IMPORT QUANTITY */}
          <div className="bg-white dark:bg-zinc-900 p-5 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-4">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold text-zinc-700 dark:text-zinc-200 uppercase tracking-wider">
                Max Container Capacity vs Planned Import Quantity ({snapshot.containerType})
              </h4>
              {isManualQtyActive ? (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-indigo-100 text-indigo-800 dark:bg-indigo-950/60 dark:text-indigo-300">
                  Manual Partial/Custom Qty Retained
                </span>
              ) : (
                <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                  Auto-Proposed Max Capacity
                </span>
              )}
            </div>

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
                  <div className="text-[10px] text-zinc-400 uppercase font-bold">Max Capacity (Cartons)</div>
                  <div className="text-lg font-black text-zinc-900 dark:text-white mt-0.5" data-testid="sim-max-cartons">
                    {cap.estimatedCartons !== null ? cap.estimatedCartons.toLocaleString() : "—"}
                  </div>
                  <div className="text-[10px] text-zinc-500">Limiting: {cap.limitingFactor}</div>
                </div>
                <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                  <div className="text-[10px] text-zinc-400 uppercase font-bold">Max Capacity (Units)</div>
                  <div className="text-lg font-black text-zinc-900 dark:text-white mt-0.5" data-testid="sim-max-units">
                    {cap.estimatedUnits !== null ? cap.estimatedUnits.toLocaleString() : "—"}
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    Vol: {cap.volumeLimitedCartons ?? "—"} / Wt: {cap.weightLimitedCartons ?? "—"} ctns
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-indigo-50/50 dark:bg-indigo-950/20 border border-indigo-200 dark:border-indigo-800">
                  <div className="text-[10px] text-indigo-600 dark:text-indigo-400 uppercase font-bold">Planned Import Qty</div>
                  <div className="text-lg font-black text-indigo-700 dark:text-indigo-300 mt-0.5" data-testid="sim-planned-units">
                    {plannedQtyEffective !== null ? `${plannedQtyEffective.toLocaleString()} EA` : "—"}
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    {oceanResult.containerCount ?? "—"} × {snapshot.containerType}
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

      {/* VIEW 1: LANDED COST & SELLING PRICE CALCULATOR */}
      <div className="bg-white dark:bg-zinc-900 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-zinc-100 dark:border-zinc-800 pb-3">
          <div>
            <h4 className="text-xs font-bold text-zinc-900 dark:text-white uppercase tracking-wider">
              1. Landed Cost & Selling Price Calculator ({shippingMethod === "OCEAN_FCL" ? `Ocean FCL · ${snapshot.containerType}` : "Express Freight · TwoDay"})
            </h4>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
              공유 Landed Cost 엔진 산출 결과 (목표 마진: Letusto {snapshot.letustoTargetMarginPct}% / Retailer {snapshot.retailerTargetMarginPct}%)
            </p>
          </div>
          <div className="flex items-center gap-1.5 text-[11px] bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 rounded-lg px-2.5 py-1">
            <span className="text-zinc-500">Letusto %</span>
            <input
              type="number"
              min="0"
              max="99"
              step="1"
              value={snapshot.letustoTargetMarginPct}
              onChange={(e) => updateSnapshotField("letustoTargetMarginPct", Number(e.target.value) || 0)}
              className="w-12 text-right font-bold bg-transparent focus:outline-none"
            />
            <span className="text-zinc-300">|</span>
            <span className="text-zinc-500">Retailer %</span>
            <input
              type="number"
              min="0"
              max="99"
              step="1"
              value={snapshot.retailerTargetMarginPct}
              onChange={(e) => updateSnapshotField("retailerTargetMarginPct", Number(e.target.value) || 0)}
              className="w-12 text-right font-bold bg-transparent focus:outline-none"
            />
          </div>
        </div>

        {displayBreakdown ? (
          <>
            {isProvisionalPreview && (
              <div
                data-testid="provisional-preview-banner"
                className="p-3 rounded-xl bg-amber-50 dark:bg-amber-950/30 border border-amber-300 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200 font-semibold"
              >
                ⚠️ PROVISIONAL (Volume-Only Preview): 중량/적재한도 검증 오류가 있어 용적 기준 임시 시뮬레이션 결과만 표시합니다. 물류 스펙 수정 전에는 Trading 운영 원가 확정이 차단됩니다.
              </div>
            )}
            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div className="p-4 rounded-xl bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-800">
                <div className="text-[10px] font-bold uppercase text-indigo-600 dark:text-indigo-400">
                  Estimated Landed Cost / Unit {provisional.isProvisional ? "(PROVISIONAL)" : ""}
                </div>
                <div className="text-2xl font-black text-indigo-900 dark:text-indigo-100 mt-1" data-testid="sim-landed-cost-unit">
                  ${displayBreakdown.landedCostPerUnitUsd.toFixed(2)}
                </div>
                <div className="text-[10px] text-indigo-700/80 dark:text-indigo-300/80 mt-0.5">
                  Exact: ${displayBreakdown.landedCostPerUnitUsd.toFixed(4)}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
                <div className="text-[10px] font-bold uppercase text-zinc-500">Import Cost / Unit</div>
                <div className="text-2xl font-black text-zinc-900 dark:text-white mt-1">
                  ${displayBreakdown.importCostPerUnitUsd.toFixed(2)}
                </div>
                <div className="text-[10px] text-zinc-500 mt-0.5">
                  Freight ${displayBreakdown.logisticsPerUnitUsd.toFixed(2)} + Duty ${displayBreakdown.dutyPerUnitUsd.toFixed(2)}
                </div>
              </div>
              <div className="p-4 rounded-xl bg-emerald-50/70 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-800">
                <div className="text-[10px] font-bold uppercase text-emerald-700 dark:text-emerald-400">
                  Rec. Wholesale ({snapshot.letustoTargetMarginPct}% GM)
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
                  Rec. SRP ({snapshot.retailerTargetMarginPct}% GM)
                </div>
                <div className="text-2xl font-black text-sky-900 dark:text-sky-100 mt-1" data-testid="sim-rec-srp">
                  {activePricing.recommendedSrpUsd !== null ? `$${activePricing.recommendedSrpUsd.toFixed(2)}` : "—"}
                </div>
                <div className="text-[10px] text-sky-700/80 dark:text-sky-300/80 mt-0.5">
                  Retailer GM: {activePricing.recommendedRetailerActualMarginPct?.toFixed(1) ?? "—"}%
                </div>
              </div>
            </div>

            {/* Live Current Price Comparison (when Catalog/Trading reference prices exist) */}
            {(snapshot.referenceCurrentWholesaleUsd !== null || snapshot.referenceCurrentSrpUsd !== null) && (
              <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
                <div>
                  <div className="text-[10px] font-bold uppercase text-zinc-400">Current Wholesale vs Recommended</div>
                  <div className="font-mono font-bold text-sm mt-0.5">
                    {snapshot.referenceCurrentWholesaleUsd !== null ? `$${snapshot.referenceCurrentWholesaleUsd.toFixed(2)}` : "—"} →{" "}
                    <span className="text-emerald-600">${activePricing.recommendedWholesaleUsd?.toFixed(2) ?? "—"}</span>
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    Current Letusto GM: {activePricing.existingComparison.letustoGrossMarginPct !== null ? `${activePricing.existingComparison.letustoGrossMarginPct.toFixed(1)}%` : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold uppercase text-zinc-400">Current SRP vs Recommended</div>
                  <div className="font-mono font-bold text-sm mt-0.5">
                    {snapshot.referenceCurrentSrpUsd !== null ? `$${snapshot.referenceCurrentSrpUsd.toFixed(2)}` : "—"} →{" "}
                    <span className="text-sky-600">${activePricing.recommendedSrpUsd?.toFixed(2) ?? "—"}</span>
                  </div>
                  <div className="text-[10px] text-zinc-500">
                    Current Retailer GM: {activePricing.existingComparison.retailerGrossMarginPct !== null ? `${activePricing.existingComparison.retailerGrossMarginPct.toFixed(1)}%` : "—"}
                  </div>
                </div>
                <div>
                  <div className="text-[10px] font-bold uppercase text-zinc-400">Current MAP (Independent)</div>
                  <div className="font-mono font-bold text-sm mt-0.5">
                    {snapshot.referenceCurrentMapUsd !== null ? `$${snapshot.referenceCurrentMapUsd.toFixed(2)}` : "—"}
                  </div>
                  <div className="text-[10px] text-zinc-500">시뮬레이터는 기존 판매가를 자동 변경하지 않습니다.</div>
                </div>
              </div>
            )}

            {/* Detailed Line Items with Provenance Badges */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
              <div className="p-4 rounded-xl border border-zinc-200 dark:border-zinc-800 space-y-2">
                <div className="font-bold text-zinc-700 dark:text-zinc-200 pb-1 border-b border-zinc-100 dark:border-zinc-800">
                  Total Shipment Breakdown
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">FOB / Unit</span>
                  <span className="font-mono font-bold">${displayBreakdown.fobUnitCostUsd.toFixed(2)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Planned Import Quantity</span>
                  <span className="font-mono font-bold">{displayBreakdown.importQuantity.toLocaleString()} EA</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Total Merchandise Cost</span>
                  <span className="font-mono font-bold">${displayBreakdown.totalProductCostUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-zinc-500">Total Logistics Cost</span>
                  <span className="flex items-center gap-1.5">
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${sourceBadgeLabel(activeResult?.resolvedInputs.logisticsCostPerContainerUsd?.source).cls}`}>
                      {sourceBadgeLabel(activeResult?.resolvedInputs.logisticsCostPerContainerUsd?.source).label}
                    </span>
                    <span className="font-mono font-bold">${displayBreakdown.totalLogisticsCostUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                  </span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-zinc-500">Estimated Customs Value ({activeResult?.dutyEstimationBasis})</span>
                  <span className="font-mono">${displayBreakdown.estimatedCustomsValueUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between items-center">
                  <span className="text-zinc-500">Estimated Duty Total ({activeResult?.resolvedInputs.dutyRatePct.value}%)</span>
                  <span className="flex items-center gap-1.5">
                    <span className={`px-1.5 py-0.5 rounded text-[9px] font-bold ${sourceBadgeLabel(activeResult?.resolvedInputs.dutyRatePct.source).cls}`}>
                      {sourceBadgeLabel(activeResult?.resolvedInputs.dutyRatePct.source).label}
                    </span>
                    <span className="font-mono font-bold">${displayBreakdown.estimatedDutyTotalUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-zinc-500">Other Import Costs</span>
                  <span className="font-mono">${displayBreakdown.otherImportCostTotalUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between pt-2 border-t border-zinc-100 dark:border-zinc-800 font-bold">
                  <span>Total Import Cost</span>
                  <span className="font-mono">${displayBreakdown.totalImportCostUsd.toLocaleString("en-US", { minimumFractionDigits: 2 })}</span>
                </div>
                <div className="flex justify-between font-black text-indigo-700 dark:text-indigo-300">
                  <span>Total Landed Cost</span>
                  <span className="font-mono">
                    ${(displayBreakdown.totalProductCostUsd + displayBreakdown.totalImportCostUsd).toLocaleString("en-US", { minimumFractionDigits: 2 })}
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
                    <span className="font-mono">${displayBreakdown.fobUnitCostUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Logistics Cost / Unit</span>
                    <span className="font-mono">${displayBreakdown.logisticsPerUnitUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Estimated Duty / Unit</span>
                    <span className="font-mono">${displayBreakdown.dutyPerUnitUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-zinc-500">Other Import Cost / Unit</span>
                    <span className="font-mono">${displayBreakdown.otherImportCostPerUnitUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between pt-2 border-t border-zinc-100 dark:border-zinc-800 font-bold">
                    <span>Import Cost / Unit</span>
                    <span className="font-mono">${displayBreakdown.importCostPerUnitUsd.toFixed(4)}</span>
                  </div>
                  <div className="flex justify-between font-black text-indigo-700 dark:text-indigo-300">
                    <span>Landed Cost / Unit</span>
                    <span className="font-mono">${displayBreakdown.landedCostPerUnitUsd.toFixed(4)}</span>
                  </div>
                </div>

                {/* Explicit Action Buttons */}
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
                  >
                    📦 Apply to Catalog
                  </button>
                  <button
                    type="button"
                    data-testid="sim-send-to-trading-btn"
                    disabled={!selectedProduct?.id || provisional.blocksOperationalConfirmation}
                    onClick={() => {
                      setReviewFeedback(null);
                      setShowReviewModal(true);
                    }}
                    className="px-3.5 py-2 rounded-lg bg-indigo-600 text-white text-xs font-bold hover:bg-indigo-700 disabled:opacity-40 transition cursor-pointer"
                    title={
                      provisional.blocksOperationalConfirmation
                        ? "물류/중량 검증 오류가 있는 임시 계산은 운영 원가 검토로 전송할 수 없습니다."
                        : "Trading 원가 검토 후보로 전송"
                    }
                  >
                    📋 Send to Trading Review
                  </button>
                </div>
              </div>
            </div>
          </>
        ) : (
          <div className="p-4 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-dashed border-zinc-300 dark:border-zinc-700 text-xs text-zinc-500 text-center">
            필수 입력값(FOB, 마스터 카톤 물류 스펙, 컨테이너 운임 또는 Express 견적)을 입력하면 Landed Cost 및 권장 가격이 실시간 산출됩니다. (미설정 운임은 $0으로 가정하지 않습니다.)
          </div>
        )}
      </div>

      {/* VIEW 2: OCEAN FCL VS EXPRESS/TWODAY COMPARISON */}
      <div className="bg-white dark:bg-zinc-900 p-6 rounded-2xl border border-zinc-200 dark:border-zinc-800 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 border-b border-zinc-100 dark:border-zinc-800 pb-2">
          <h4 className="text-xs font-bold text-zinc-900 dark:text-white uppercase tracking-wider">
            2. Ocean FCL vs Express / TwoDay Comparison (운송 방식 비교)
          </h4>
          {comparison.lowerCostMethod && comparison.unitSavingsUsd !== null && (
            <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
              {comparison.lowerCostMethod === "OCEAN_FCL" ? "Ocean FCL" : "Express"} 단가 절감: -${comparison.unitSavingsUsd.toFixed(2)}/EA (-{comparison.unitSavingsPct?.toFixed(1)}%)
            </span>
          )}
        </div>

        {/* Mandatory Comparison Assumption, Duty Basis & Cost Coverage Disclosure */}
        <div className="p-3 rounded-xl bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800 text-[11px] text-zinc-600 dark:text-zinc-400 space-y-1">
          <div>
            <strong>Duty Estimation Basis:</strong> {globalSettings.dutyEstimationBasis === "CIF_ESTIMATE" ? "CIF Estimate (FOB + Logistics)" : "FOB Value (Planning Basis — not a statutory HTS determination)"} · <strong>Settings v{globalSettings.version}</strong>
          </div>
          <div>
            <strong>Logistics Cost Coverage:</strong> {globalSettings.logisticsCostCoverageNotes}
          </div>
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

      {/* DELIBERATE RELOAD FROM CATALOG WARNING MODAL */}
      {showReloadConfirm && selectedProduct && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div
            data-testid="reload-catalog-warning-modal"
            className="bg-white dark:bg-zinc-900 rounded-2xl border border-zinc-200 dark:border-zinc-800 max-w-md w-full p-6 space-y-4 shadow-xl"
          >
            <h3 className="text-sm font-bold text-amber-700 dark:text-amber-300">
              ⚠️ Reload from Catalog (편집된 시뮬레이션 덮어쓰기 경고)
            </h3>
            <p className="text-xs text-zinc-600 dark:text-zinc-300 leading-relaxed">
              현재 시뮬레이션 스냅샷에 수정된 입력값이 있습니다. <strong>{selectedProduct.name}</strong>의 카탈로그 원본 값으로 다시 불러오면 현재 편집 중인 시뮬레이션 입력값이 교체됩니다. 계속하시겠습니까?
            </p>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowReloadConfirm(false)}
                className="px-3.5 py-2 rounded-lg border border-zinc-200 dark:border-zinc-700 text-xs font-semibold cursor-pointer"
              >
                취소 (편집 유지)
              </button>
              <button
                type="button"
                data-testid="confirm-reload-catalog-btn"
                onClick={handleConfirmReload}
                className="px-4 py-2 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 cursor-pointer"
              >
                카탈로그에서 다시 불러오기
              </button>
            </div>
          </div>
        </div>
      )}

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
