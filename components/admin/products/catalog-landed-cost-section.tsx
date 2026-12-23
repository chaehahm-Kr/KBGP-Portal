"use client";

import React, { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import {
  DEFAULT_GLOBAL_IMPORT_SETTINGS,
  calculateOceanFclLandedCost,
  calculateReverseTargetFob,
  calculateTargetMarginPricing,
  computeLandedCostInputsFingerprint,
  resolveEffectiveTargetMargins,
  type ContainerType,
  type EstimationMode,
  type GlobalImportCostSettings,
  type ProductLandedCostEstimateRecord,
  type ProductLandedCostOverrides,
  type ProductLogisticsInput,
  type ValueSource,
} from "@/lib/landed-cost-v1";
import {
  getGlobalImportCostSettingsAction,
  getProductLandedCostEstimateAction,
  resetProductLandedCostOverridesAction,
  saveProductLandedCostEstimateAction,
} from "@/lib/landed-cost-v1/server-actions";

interface Props {
  productId: string;
  fobUnitCostUsd: number | null;
  logistics: ProductLogisticsInput;
  /** Existing Curation Base values (preserved; never silently overwritten) */
  curationLandedCostUsd: number | null;
  curationWholesaleUsd: number | null;
  curationSrpUsd: number | null;
  curationMapUsd: number | null;
  onNavigateToLogistics: () => void;
  /** Explicit user action to apply recommended Wholesale & SRP to Catalog Curation Base inputs */
  onApplyRecommendedPrices: (prices: { wholesaleUsd: number; srpUsd: number; landedCostUsd: number }) => void;
  /** Optional callback to sync saved Landed Cost into Curation Base input when user explicitly opts in */
  onLandedCostSynced?: (landedCostUsd: number) => void;
}

const SOURCE_BADGE_MAP: Record<ValueSource, { label: string; cls: string }> = {
  GLOBAL_DEFAULT: {
    label: "글로벌 기본값",
    cls: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  },
  PRODUCT_OVERRIDE: {
    label: "제품 오버라이드",
    cls: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-300",
  },
  SCENARIO_OVERRIDE: {
    label: "시나리오 설정",
    cls: "bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300",
  },
  SAVED_SIMULATION: {
    label: "저장 시뮬레이션",
    cls: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  },
  MANUAL_ESTIMATE: {
    label: "수동 추정",
    cls: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  },
  LEGACY_MANUAL: {
    label: "기존 수동값",
    cls: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  },
  PRODUCT_MASTER: {
    label: "마스터 값",
    cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  },
  TWODAY_API: {
    label: "TwoDay API",
    cls: "bg-blue-100 text-blue-800 dark:bg-blue-950 dark:text-blue-300",
  },
};

function SourceBadge({ source }: { source: ValueSource }) {
  const cfg = SOURCE_BADGE_MAP[source];
  return (
    <span className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-semibold ${cfg.cls}`}>
      {cfg.label}
    </span>
  );
}

export function CatalogLandedCostSection({
  productId,
  fobUnitCostUsd,
  logistics,
  curationLandedCostUsd,
  curationWholesaleUsd,
  curationSrpUsd,
  curationMapUsd,
  onNavigateToLogistics,
  onApplyRecommendedPrices,
  onLandedCostSynced,
}: Props) {
  const [settings, setSettings] = useState<GlobalImportCostSettings>(DEFAULT_GLOBAL_IMPORT_SETTINGS);
  const [savedRecord, setSavedRecord] = useState<ProductLandedCostEstimateRecord | null>(null);
  const [legacyManualCostUsd, setLegacyManualCostUsd] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState<{ type: "success" | "error"; text: string } | null>(null);

  // Mode & Product-Level Override Inputs
  const [estimationMode, setEstimationMode] = useState<EstimationMode>("AUTO");
  const [ovContainerType, setOvContainerType] = useState<string>("");
  const [ovDutyRate, setOvDutyRate] = useState<string>("");
  const [ovLogisticsCost, setOvLogisticsCost] = useState<string>("");
  const [ovImportQty, setOvImportQty] = useState<string>("");
  const [ovOtherCost, setOvOtherCost] = useState<string>("0");
  const [ovOtherCostNote, setOvOtherCostNote] = useState<string>("");
  const [ovEfficiency, setOvEfficiency] = useState<string>("");
  const [ovLetustoMargin, setOvLetustoMargin] = useState<string>("");
  const [ovRetailerMargin, setOvRetailerMargin] = useState<string>("");

  // Manual Estimate Inputs
  const [manualCostInput, setManualCostInput] = useState<string>("");
  const [manualReasonInput, setManualReasonInput] = useState<string>("");
  const [syncToCurationBase, setSyncToCurationBase] = useState<boolean>(false);

  // Reverse Target FOB Calculator State & Expandable UX State (KSN-LC-001-R2)
  const [targetSrpInput, setTargetSrpInput] = useState<string>(
    curationSrpUsd ? curationSrpUsd.toFixed(2) : ""
  );
  const [showDetailedBreakdown, setShowDetailedBreakdown] = useState(false);
  const [showReverseFob, setShowReverseFob] = useState(false);
  const [showApplyPreview, setShowApplyPreview] = useState(false);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [settingsRes, estRes] = await Promise.all([
          getGlobalImportCostSettingsAction(),
          getProductLandedCostEstimateAction(productId, curationLandedCostUsd),
        ]);
        if (!active) return;
        setSettings(settingsRes.settings);
        setSavedRecord(estRes.record);
        setLegacyManualCostUsd(estRes.legacyManualCostUsd);

        if (estRes.record) {
          const r = estRes.record;
          setEstimationMode(r.estimationMode);
          setOvContainerType(r.overrides.containerType || "");
          setOvDutyRate(r.overrides.dutyRatePct !== null && r.overrides.dutyRatePct !== undefined ? String(r.overrides.dutyRatePct) : "");
          setOvLogisticsCost(r.overrides.logisticsCostUsd !== null && r.overrides.logisticsCostUsd !== undefined ? String(r.overrides.logisticsCostUsd) : "");
          setOvImportQty(r.overrides.importQuantity !== null && r.overrides.importQuantity !== undefined ? String(r.overrides.importQuantity) : "");
          setOvOtherCost(String(r.overrides.otherImportCostTotalUsd ?? 0));
          setOvOtherCostNote(r.overrides.otherImportCostNote || "");
          setOvEfficiency(r.overrides.loadingEfficiencyPct !== null && r.overrides.loadingEfficiencyPct !== undefined ? String(r.overrides.loadingEfficiencyPct) : "");
          setOvLetustoMargin(r.overrides.letustoTargetMarginPct !== null && r.overrides.letustoTargetMarginPct !== undefined ? String(r.overrides.letustoTargetMarginPct) : "");
          setOvRetailerMargin(r.overrides.retailerTargetMarginPct !== null && r.overrides.retailerTargetMarginPct !== undefined ? String(r.overrides.retailerTargetMarginPct) : "");
          setManualCostInput(r.manualLandedCostUsd !== null ? String(r.manualLandedCostUsd) : "");
          setManualReasonInput(r.manualReason || "");
        } else if (estRes.legacyManualCostUsd !== null) {
          // Preserve existing positive legacy landed_cost visibly without auto-overwriting!
          setManualCostInput(String(estRes.legacyManualCostUsd));
          setManualReasonInput("Legacy Curation Base Landed Cost (preserved)");
        }
      } catch (err) {
        console.error("Failed to load catalog landed cost context:", err);
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [productId, curationLandedCostUsd]);

  const parseOptNum = (v: string): number | null => {
    if (v.trim() === "") return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  };

  const currentOverrides: ProductLandedCostOverrides = useMemo(
    () => ({
      containerType: (ovContainerType || null) as ContainerType | null,
      dutyRatePct: parseOptNum(ovDutyRate),
      logisticsCostUsd: parseOptNum(ovLogisticsCost),
      importQuantity: parseOptNum(ovImportQty),
      otherImportCostTotalUsd: parseOptNum(ovOtherCost) ?? 0,
      otherImportCostNote: ovOtherCostNote.trim() || null,
      loadingEfficiencyPct: parseOptNum(ovEfficiency),
      letustoTargetMarginPct: parseOptNum(ovLetustoMargin),
      retailerTargetMarginPct: parseOptNum(ovRetailerMargin),
    }),
    [
      ovContainerType,
      ovDutyRate,
      ovLogisticsCost,
      ovImportQty,
      ovOtherCost,
      ovOtherCostNote,
      ovEfficiency,
      ovLetustoMargin,
      ovRetailerMargin,
    ]
  );

  // Authoritative Shared Engine Calculation (Ocean FCL default 40HQ)
  const calcResult = useMemo(
    () =>
      calculateOceanFclLandedCost({
        fobUnitCostUsd,
        logistics,
        globalSettings: settings,
        productOverrides: currentOverrides,
        purpose: "ESTIMATED_CATALOG",
      }),
    [fobUnitCostUsd, logistics, settings, currentOverrides]
  );

  // Stale detection against saved fingerprint
  const currentFingerprint = useMemo(() => {
    const activeContainer = currentOverrides.containerType || settings.defaultContainerType;
    const cfg = settings.containers[activeContainer] || null;
    return computeLandedCostInputsFingerprint({
      fobUnitCostUsd,
      logistics,
      settingsVersion: settings.version,
      dutyEstimationBasis: settings.dutyEstimationBasis,
      containerConfigSnapshot: cfg
        ? {
            containerType: cfg.containerType,
            totalLogisticsCostUsd: cfg.totalLogisticsCostUsd,
            availableCargoCbm: cfg.availableCargoCbm,
            maxPayloadKg: cfg.maxPayloadKg,
            loadingEfficiencyPct: cfg.loadingEfficiencyPct,
          }
        : null,
      overrides: currentOverrides,
    });
  }, [fobUnitCostUsd, logistics, settings, currentOverrides]);

  const isStale = Boolean(
    savedRecord?.inputsFingerprint && savedRecord.inputsFingerprint !== currentFingerprint
  );

  // Effective breakdown: Verified/ready breakdown OR provisional volume-only breakdown for Catalog planning preview
  const activeBreakdown = calcResult.breakdown ?? calcResult.provisionalBreakdown;
  const isProvisionalPreview = Boolean(
    calcResult.isProvisional && (calcResult.provisionalBreakdown !== null || calcResult.breakdown !== null)
  );

  // Effective Catalog Estimated Landed Cost
  const manualNum = parseOptNum(manualCostInput);
  const effectiveEstimatedLandedCostUsd: number | null =
    estimationMode === "MANUAL"
      ? manualNum && manualNum > 0
        ? manualNum
        : null
      : activeBreakdown
      ? activeBreakdown.landedCostPerUnitUsd
      : null;

  // Section 3: Target Margins & Recommended Pricing
  const resolvedMargins = useMemo(
    () => resolveEffectiveTargetMargins(settings, currentOverrides),
    [settings, currentOverrides]
  );

  const targetPricing = useMemo(
    () =>
      calculateTargetMarginPricing({
        landedCostPerUnitUsd: effectiveEstimatedLandedCostUsd,
        letustoTargetMarginPct: resolvedMargins.letustoTargetMarginPct.value,
        retailerTargetMarginPct: resolvedMargins.retailerTargetMarginPct.value,
        existingWholesaleUsd: curationWholesaleUsd,
        existingSrpUsd: curationSrpUsd,
      }),
    [effectiveEstimatedLandedCostUsd, resolvedMargins, curationWholesaleUsd, curationSrpUsd]
  );

  // Reverse Target FOB Calculator
  const reverseFob = useMemo(() => {
    const srp = parseOptNum(targetSrpInput);
    if (!srp || srp <= 0) return null;
    return calculateReverseTargetFob({
      targetSrpUsd: srp,
      letustoTargetMarginPct: resolvedMargins.letustoTargetMarginPct.value,
      retailerTargetMarginPct: resolvedMargins.retailerTargetMarginPct.value,
      dutyRatePct: calcResult.resolvedInputs.dutyRatePct.value,
      logisticsPerUnitUsd: activeBreakdown?.logisticsPerUnitUsd ?? 0,
      otherImportCostPerUnitUsd: activeBreakdown?.otherImportCostPerUnitUsd ?? 0,
      currentFobUsd: fobUnitCostUsd,
      dutyEstimationBasis: settings.dutyEstimationBasis,
    });
  }, [targetSrpInput, resolvedMargins, calcResult, activeBreakdown, fobUnitCostUsd, settings.dutyEstimationBasis]);

  const handleSaveEstimate = async () => {
    setSaving(true);
    setStatusMsg(null);
    try {
      const res = await saveProductLandedCostEstimateAction(productId, {
        estimationMode,
        shippingMethod: "OCEAN_FCL",
        overrides: currentOverrides,
        manualLandedCostUsd: estimationMode === "MANUAL" ? manualNum : savedRecord?.manualLandedCostUsd ?? null,
        manualReason: estimationMode === "MANUAL" ? manualReasonInput : savedRecord?.manualReason ?? null,
        manualSource: estimationMode === "MANUAL" ? "MANUAL_ESTIMATE" : null,
        fobUnitCostUsd,
        logistics,
        syncToCurationBase,
      });

      if (res.success && res.record) {
        setSavedRecord(res.record);
        setStatusMsg({
          type: "success",
          text: syncToCurationBase
            ? "예상 Landed Cost 저장 및 Catalog Curation Base 동기화가 완료되었습니다. (Trading 확정 원가는 변경되지 않습니다.)"
            : "예상 Landed Cost가 저장되었습니다. (Trading 확정 원가는 변경되지 않습니다.)",
        });
        if (syncToCurationBase && effectiveEstimatedLandedCostUsd && onLandedCostSynced) {
          onLandedCostSynced(Number(effectiveEstimatedLandedCostUsd.toFixed(2)));
        }
      } else {
        setStatusMsg({ type: "error", text: res.error || "예상 Landed Cost 저장에 실패했습니다." });
      }
    } catch (err: any) {
      setStatusMsg({ type: "error", text: err?.message || "저장 중 오류가 발생했습니다." });
    } finally {
      setSaving(false);
    }
  };

  const handleResetOverrides = async () => {
    setOvContainerType("");
    setOvDutyRate("");
    setOvLogisticsCost("");
    setOvImportQty("");
    setOvOtherCost("0");
    setOvOtherCostNote("");
    setOvEfficiency("");
    setOvLetustoMargin("");
    setOvRetailerMargin("");
    const res = await resetProductLandedCostOverridesAction(productId);
    if (res.success) {
      setStatusMsg({
        type: "success",
        text: "제품별 오버라이드가 Global Default로 초기화되었습니다. (기타 제품 정보는 유지됩니다.)",
      });
    } else if (res.error) {
      setStatusMsg({ type: "error", text: res.error });
    }
  };

  const blockingIssues = calcResult.issues.filter((i) => i.severity === "ERROR");
  const warningIssues = calcResult.issues.filter((i) => i.severity === "WARNING");

  return (
    <div className="space-y-6 pt-6 border-t border-zinc-200 dark:border-zinc-800">
      {/* =====================================================================
          SECTION 2: ESTIMATED LANDED COST (Catalog Planning Cost)
      ===================================================================== */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden shadow-xs">
        <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-xs font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
                SECTION 2: Estimated Landed Cost (Catalog Planning)
              </span>
              <span className="text-[10px] font-mono px-2 py-0.5 rounded bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
                Settings v{settings.version}
              </span>
              {isStale && (
                <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
                  ⚠️ Stale — 입력값 변경됨 (재저장 권장)
                </span>
              )}
              {!savedRecord && legacyManualCostUsd !== null && (
                <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-amber-50 text-amber-800 dark:bg-amber-950/50 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                  Legacy Manual Cost Preserved: ${legacyManualCostUsd.toFixed(2)}
                </span>
              )}
            </div>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
              기본 Ocean FCL / {settings.defaultContainerType} 기준 카탈로그 기획 원가입니다. 확정된 Trading 운영 원가와는 분리됩니다.
            </p>
          </div>

          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-md border border-zinc-200 dark:border-zinc-700 bg-white dark:bg-zinc-950 p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setEstimationMode("AUTO")}
                className={`px-2.5 py-1 rounded font-bold cursor-pointer ${
                  estimationMode === "AUTO"
                    ? "bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950"
                    : "text-zinc-600 dark:text-zinc-400"
                }`}
              >
                A. Auto Calculated
              </button>
              <button
                type="button"
                onClick={() => setEstimationMode("MANUAL")}
                className={`px-2.5 py-1 rounded font-bold cursor-pointer ${
                  estimationMode === "MANUAL"
                    ? "bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950"
                    : "text-zinc-600 dark:text-zinc-400"
                }`}
              >
                B. Manual Estimate
              </button>
            </div>
            <button
              type="button"
              onClick={handleResetOverrides}
              className="px-2.5 py-1.5 text-[11px] font-semibold rounded border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800 cursor-pointer"
            >
              Reset to Global Default
            </button>
          </div>
        </div>

        <div className="p-4 space-y-4">
          {statusMsg && (
            <div
              className={`p-3 rounded-lg text-xs border ${
                statusMsg.type === "success"
                  ? "bg-emerald-50 dark:bg-emerald-950/40 text-emerald-800 dark:text-emerald-200 border-emerald-200 dark:border-emerald-800"
                  : "bg-red-50 dark:bg-red-950/40 text-red-800 dark:text-red-200 border-red-200 dark:border-red-800"
              }`}
            >
              {statusMsg.text}
            </div>
          )}

          {/* Product Data Snapshot Used — Separating Max Capacity from Planned Import Quantity */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-[11px] p-3 rounded-lg bg-zinc-50 dark:bg-zinc-950 border border-zinc-200 dark:border-zinc-800">
            <div>
              <span className="text-zinc-400 block">FOB Unit Price</span>
              <strong className="text-zinc-900 dark:text-white font-mono">
                {fobUnitCostUsd !== null ? `$${fobUnitCostUsd.toFixed(2)}` : "Missing"}
              </strong>
            </div>
            <div>
              <span className="text-zinc-400 block">Carton Spec (CBM / Wt)</span>
              <strong className="text-zinc-900 dark:text-white font-mono">
                {calcResult.capacity?.derivedCartonCbm
                  ? `${calcResult.capacity.derivedCartonCbm.toFixed(5)} CBM`
                  : "Missing"}{" "}
                / {logistics.cartonWeightKg ?? "—"}kg
              </strong>
              <span className="text-[10px] text-zinc-400 block">
                {logistics.cartonPackQty ?? "—"} pcs/ctn
              </span>
            </div>
            <div>
              <span className="text-zinc-400 block">Effective Container Freight</span>
              <strong className="text-zinc-900 dark:text-white font-mono">
                {calcResult.resolvedInputs.logisticsCostPerContainerUsd?.value != null
                  ? `$${calcResult.resolvedInputs.logisticsCostPerContainerUsd.value.toLocaleString()}`
                  : "Not Configured"}
              </strong>
              <div className="mt-0.5 flex items-center gap-1 flex-wrap">
                {calcResult.resolvedInputs.logisticsCostPerContainerUsd && (
                  <SourceBadge source={calcResult.resolvedInputs.logisticsCostPerContainerUsd.source} />
                )}
                {calcResult.resolvedInputs.logisticsCostPerContainerUsd?.source === "PRODUCT_OVERRIDE" &&
                  settings.containers[(ovContainerType as ContainerType) || settings.defaultContainerType]
                    ?.totalLogisticsCostUsd === null && (
                    <span className="text-[9px] text-zinc-400">
                      (Global {(ovContainerType as ContainerType) || settings.defaultContainerType}: Not Configured)
                    </span>
                  )}
              </div>
            </div>
            <div>
              <span className="text-zinc-400 block">
                Max Capacity ({calcResult.resolvedInputs.containerType?.value || settings.defaultContainerType})
              </span>
              {calcResult.capacity?.estimatedUnits ? (
                <>
                  <strong className="text-zinc-900 dark:text-white font-mono">
                    {calcResult.capacity.estimatedUnits.toLocaleString()} pcs
                  </strong>
                  <span className="text-[10px] text-zinc-500 block">
                    {calcResult.capacity.estimatedCartons?.toLocaleString()} ctns ·{" "}
                    {calcResult.capacity.isProvisional ? (
                      <span className="text-amber-700 dark:text-amber-300 font-semibold">
                        Provisional ({calcResult.capacity.limitingFactor})
                      </span>
                    ) : (
                      <span>Verified ({calcResult.capacity.limitingFactor})</span>
                    )}
                  </span>
                </>
              ) : (
                <strong className="text-red-600 dark:text-red-400 font-mono">Unavailable</strong>
              )}
            </div>
            <div>
              <span className="text-zinc-400 block">Planned Import Qty</span>
              <strong className="text-zinc-900 dark:text-white font-mono">
                {calcResult.resolvedInputs.importQuantity.value !== null
                  ? `${calcResult.resolvedInputs.importQuantity.value.toLocaleString()} pcs`
                  : "Unavailable"}
              </strong>
              <span className="text-[10px] text-zinc-400 block">
                {calcResult.resolvedInputs.importQuantity.source === "PRODUCT_OVERRIDE"
                  ? "Manual Override"
                  : "Auto Max Capacity"}
              </span>
            </div>
            <div>
              <span className="text-zinc-400 block">계산 상태</span>
              {calcResult.isReady && !calcResult.isProvisional ? (
                <strong className="text-emerald-700 dark:text-emerald-400">검증 완료</strong>
              ) : calcResult.isReady && calcResult.isProvisional ? (
                <strong className="text-amber-700 dark:text-amber-300">용적 기준 추정</strong>
              ) : (
                <strong className="text-red-600 dark:text-red-400">계산 불가</strong>
              )}
            </div>
          </div>

          {/* Provisional Volume-Only Notice (Concise Korean R2) */}
          {isProvisionalPreview && activeBreakdown && (
            <div className="p-2.5 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/70 dark:bg-amber-950/30 text-[11px] text-amber-900 dark:text-amber-200 flex flex-wrap items-center justify-between gap-2">
              <span>
                ⚠️ <strong>용적(CBM) 기준 임시 추정</strong> — 물리적 하중 미검증 (저장·운영 확정 가능, 경고 스냅샷 보존)
              </span>
              <button
                type="button"
                onClick={onNavigateToLogistics}
                className="font-bold underline cursor-pointer"
              >
                물류 정보 확인 →
              </button>
            </div>
          )}

          {/* Blocking Errors & Remediation Links */}
          {blockingIssues.length > 0 && (
            <div className="p-3.5 rounded-lg border border-red-200 dark:border-red-900 bg-red-50/70 dark:bg-red-950/30 space-y-2">
              <div className="text-xs font-bold text-red-800 dark:text-red-300">
                ⚠️ 자동 Estimated Landed Cost 계산 불가 ({blockingIssues.length}건 확인 필요)
              </div>
              <ul className="space-y-1.5 text-xs text-red-700 dark:text-red-200">
                {blockingIssues.map((issue, idx) => (
                  <li key={`${issue.code}-${idx}`} className="flex flex-wrap items-center justify-between gap-2">
                    <span>• {issue.message}</span>
                    {issue.remediationTarget === "LOGISTICS_TAB" && (
                      <button
                        type="button"
                        onClick={onNavigateToLogistics}
                        className="text-[11px] font-bold underline text-red-800 dark:text-red-300 cursor-pointer"
                      >
                        Logistics 탭에서 수정 →
                      </button>
                    )}
                    {issue.remediationTarget === "SCENARIO_SETTINGS" && (
                      <Link
                        href="/admin/products/pricing-profitability"
                        className="text-[11px] font-bold underline text-red-800 dark:text-red-300"
                      >
                        Scenario Settings 설정 →
                      </Link>
                    )}
                  </li>
                ))}
              </ul>
              <p className="text-[11px] text-red-600 dark:text-red-300">
                필수 데이터가 누락·불일치할 때는 $0으로 추정하지 않습니다. 위 항목을 보완하거나 상단에서 <strong>B. Manual Estimate</strong> 모드를 사용해 주세요.
              </p>
            </div>
          )}

          {/* Non-blocking Warnings */}
          {warningIssues.length > 0 && (
            <div className="p-3 rounded-lg border border-amber-200 dark:border-amber-900 bg-amber-50/70 dark:bg-amber-950/30 space-y-1 text-xs text-amber-800 dark:text-amber-200">
              {warningIssues.map((w, idx) => (
                <div key={`${w.code}-${idx}`}>ℹ️ {w.message}</div>
              ))}
            </div>
          )}

          {/* Product-Level Overrides Grid */}
          <div className="grid grid-cols-1 sm:grid-cols-3 lg:grid-cols-6 gap-3 text-xs">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-zinc-700 dark:text-zinc-300">Container</label>
                {calcResult.resolvedInputs.containerType && (
                  <SourceBadge source={calcResult.resolvedInputs.containerType.source} />
                )}
              </div>
              <select
                value={ovContainerType}
                onChange={(e) => setOvContainerType(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
              >
                <option value="">Global ({settings.defaultContainerType})</option>
                <option value="20FT">20FT</option>
                <option value="40FT">40FT</option>
                <option value="40HQ">40HQ</option>
              </select>
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-zinc-700 dark:text-zinc-300">Duty Rate (%)</label>
                <SourceBadge source={calcResult.resolvedInputs.dutyRatePct.source} />
              </div>
              <input
                type="number"
                step="0.1"
                placeholder={`${settings.defaultDutyRatePct}%`}
                value={ovDutyRate}
                onChange={(e) => setOvDutyRate(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-zinc-700 dark:text-zinc-300">Logistics ($)</label>
                {calcResult.resolvedInputs.logisticsCostPerContainerUsd && (
                  <SourceBadge source={calcResult.resolvedInputs.logisticsCostPerContainerUsd.source} />
                )}
              </div>
              <input
                type="number"
                step="1"
                placeholder={
                  settings.containers[(ovContainerType as ContainerType) || settings.defaultContainerType]
                    ?.totalLogisticsCostUsd !== null
                    ? `$${settings.containers[(ovContainerType as ContainerType) || settings.defaultContainerType].totalLogisticsCostUsd}`
                    : "Not Configured"
                }
                value={ovLogisticsCost}
                onChange={(e) => setOvLogisticsCost(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-zinc-700 dark:text-zinc-300">Planned Qty</label>
                {ovImportQty.trim() !== "" ? (
                  <button
                    type="button"
                    onClick={() => setOvImportQty("")}
                    className="text-[10px] font-semibold text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    title="자동 최대 적재 수량으로 초기화"
                  >
                    ↺ Auto Max
                  </button>
                ) : (
                  <SourceBadge source={calcResult.resolvedInputs.importQuantity.source} />
                )}
              </div>
              <input
                type="number"
                step="1"
                placeholder={
                  calcResult.capacity?.estimatedUnits
                    ? `Auto (${calcResult.capacity.estimatedUnits.toLocaleString()})`
                    : "Auto"
                }
                value={ovImportQty}
                onChange={(e) => setOvImportQty(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-zinc-700 dark:text-zinc-300">Other Cost ($)</label>
                <SourceBadge source={calcResult.resolvedInputs.otherImportCostTotalUsd.source} />
              </div>
              <input
                type="number"
                step="1"
                min={0}
                value={ovOtherCost}
                onChange={(e) => setOvOtherCost(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-zinc-700 dark:text-zinc-300">Efficiency (%)</label>
                {calcResult.resolvedInputs.loadingEfficiencyPct && (
                  <SourceBadge source={calcResult.resolvedInputs.loadingEfficiencyPct.source} />
                )}
              </div>
              <input
                type="number"
                step="1"
                min={1}
                max={100}
                placeholder="100%"
                value={ovEfficiency}
                onChange={(e) => setOvEfficiency(e.target.value)}
                className="w-full px-2 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
              />
            </div>
          </div>

          {/* Simplified Key Result Summary + Expandable Cost Breakdown (KSN-LC-001-R2) */}
          <div className="flex flex-wrap items-center justify-between gap-3 p-3.5 rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/40 dark:bg-indigo-950/20">
            <div className="flex flex-wrap items-center gap-5">
              <div>
                <div className="text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">
                  {isProvisionalPreview ? "예상 Landed Cost (용적 기준)" : "예상 Landed Cost / 단위"}
                </div>
                <div className="text-xl font-extrabold font-mono text-zinc-950 dark:text-white">
                  {activeBreakdown ? `$${activeBreakdown.landedCostPerUnitUsd.toFixed(2)}` : "—"}
                </div>
              </div>
              <div className="text-[11px] text-zinc-600 dark:text-zinc-300 font-mono space-x-3">
                <span>FOB: {activeBreakdown ? `$${activeBreakdown.fobUnitCostUsd.toFixed(2)}` : "—"}</span>
                <span>물류: {activeBreakdown ? `$${activeBreakdown.logisticsPerUnitUsd.toFixed(2)}` : "—"}</span>
                <span>관세: {activeBreakdown ? `$${activeBreakdown.dutyPerUnitUsd.toFixed(2)}` : "—"}</span>
                <span>수입비용 합계: {activeBreakdown ? `$${activeBreakdown.importCostPerUnitUsd.toFixed(2)}` : "—"}</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowDetailedBreakdown((p) => !p)}
              className="text-[11px] font-semibold text-indigo-700 dark:text-indigo-300 hover:underline cursor-pointer"
            >
              {showDetailedBreakdown ? "상세 내역 접기 ▲" : "상세 비용 내역 보기 ▼"}
            </button>
          </div>

          {showDetailedBreakdown && (
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
              {[
                { label: "FOB / 단위", val: activeBreakdown?.fobUnitCostUsd },
                { label: "물류비 / 단위", val: activeBreakdown?.logisticsPerUnitUsd },
                { label: "예상 관세 / 단위", val: activeBreakdown?.dutyPerUnitUsd },
                { label: "기타 수입비용 / 단위", val: activeBreakdown?.otherImportCostPerUnitUsd },
                { label: "수입비용 합계 / 단위", val: activeBreakdown?.importCostPerUnitUsd },
                {
                  label: isProvisionalPreview ? "임시 Landed / 단위" : "계산 Landed / 단위",
                  val: activeBreakdown?.landedCostPerUnitUsd,
                  highlight: true,
                },
              ].map((item) => (
                <div
                  key={item.label}
                  className={`p-3 rounded-lg border ${
                    item.highlight
                      ? "border-indigo-300 dark:border-indigo-800 bg-indigo-50/50 dark:bg-indigo-950/30"
                      : "border-zinc-200 dark:border-zinc-800 bg-zinc-50/50 dark:bg-zinc-950/40"
                  }`}
                >
                  <div className="text-[10px] font-semibold text-zinc-500 dark:text-zinc-400">
                    {item.label}
                  </div>
                  <div className="text-base font-extrabold font-mono text-zinc-950 dark:text-white mt-0.5">
                    {item.val !== undefined && item.val !== null ? `$${item.val.toFixed(2)}` : "—"}
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Manual Estimate Panel (Option B) */}
          {estimationMode === "MANUAL" && (
            <div className="p-4 rounded-lg border border-amber-300 dark:border-amber-800 bg-amber-50/40 dark:bg-amber-950/20 space-y-3 text-xs">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <div className="font-bold text-amber-900 dark:text-amber-200">
                  B. Manual Estimated Landed Cost (자동 계산값과 비교 보존됨)
                </div>
                <SourceBadge source="MANUAL_ESTIMATE" />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Manual Landed Cost (USD) *
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min={0.01}
                    placeholder="예: 6.25"
                    value={manualCostInput}
                    onChange={(e) => setManualCostInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                  />
                </div>
                <div>
                  <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                    Reason / Source *
                  </label>
                  <input
                    type="text"
                    placeholder="예: 포워더 수동 견적서 기준, 카톤 규격 확인 전 임시 추정"
                    value={manualReasonInput}
                    onChange={(e) => setManualReasonInput(e.target.value)}
                    className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                  />
                </div>
              </div>
              {savedRecord?.manualUpdatedAt && (
                <p className="text-[11px] text-zinc-500">
                  최근 수동 입력: {savedRecord.manualUpdatedByName || "Admin"} ·{" "}
                  {new Date(savedRecord.manualUpdatedAt).toLocaleString()}
                </p>
              )}
            </div>
          )}

          {/* Save Controls */}
          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-zinc-100 dark:border-zinc-800">
            <label className="inline-flex items-center gap-2 text-xs text-zinc-600 dark:text-zinc-300 cursor-pointer">
              <input
                type="checkbox"
                checked={syncToCurationBase}
                onChange={(e) => setSyncToCurationBase(e.target.checked)}
                className="rounded border-zinc-300"
              />
              <span>
                저장 시 Catalog Curation Base Landed Cost에도 반영 (Trading 확정 운영 원가는 절대 변경되지 않음)
              </span>
            </label>
            <button
              type="button"
              disabled={saving || loading}
              onClick={handleSaveEstimate}
              className="px-4 py-2 text-xs font-bold rounded bg-zinc-950 dark:bg-zinc-100 text-white dark:text-zinc-950 hover:bg-zinc-800 dark:hover:bg-zinc-200 disabled:opacity-50 cursor-pointer"
            >
              {saving ? "저장 중..." : "Estimated Landed Cost 저장"}
            </button>
          </div>
        </div>
      </div>

      {/* =====================================================================
          SECTION 3: TARGET MARGIN & RECOMMENDED PRICING + REVERSE FOB
      ===================================================================== */}
      <div className="rounded-xl border border-zinc-200 dark:border-zinc-800 bg-white dark:bg-zinc-900 overflow-hidden shadow-xs">
        <div className="p-4 border-b border-zinc-200 dark:border-zinc-800 bg-zinc-50/70 dark:bg-zinc-950/40 flex flex-wrap items-center justify-between gap-3">
          <div>
            <span className="text-xs font-bold uppercase tracking-wider text-zinc-900 dark:text-white">
              SECTION 3: Target Margin &amp; Recommended Pricing
            </span>
            <p className="text-[11px] text-zinc-500 dark:text-zinc-400 mt-0.5">
              Gross Margin 기준 권장 도매가·권장 SRP(센트 절상)를 계산하며, 기존 가격·MAP·Trading 실시간 판매가는 자동 덮어쓰지 않습니다.
            </p>
          </div>
          {targetPricing.isValid &&
            targetPricing.recommendedWholesaleUsd !== null &&
            targetPricing.recommendedSrpUsd !== null &&
            effectiveEstimatedLandedCostUsd !== null && (
              <button
                type="button"
                onClick={() => setShowApplyPreview((p) => !p)}
                className="px-3.5 py-1.5 text-xs font-bold rounded bg-indigo-600 text-white hover:bg-indigo-700 cursor-pointer"
              >
                {showApplyPreview ? "적용 미리보기 닫기" : "권장가 Curation Base 적용 미리보기"}
              </button>
            )}
        </div>

        {/* Explicit Preview Confirmation before applying Recommended Prices to Curation Base (KSN-LC-001-R2) */}
        {showApplyPreview &&
          targetPricing.isValid &&
          targetPricing.recommendedWholesaleUsd !== null &&
          targetPricing.recommendedSrpUsd !== null &&
          effectiveEstimatedLandedCostUsd !== null && (
            <div className="mx-4 mt-4 p-3.5 rounded-lg border border-indigo-300 dark:border-indigo-800 bg-indigo-50/60 dark:bg-indigo-950/30 text-xs space-y-2.5">
              <div className="font-bold text-indigo-950 dark:text-indigo-100">
                Curation Base 적용 미리보기 (MAP · Trading 확정 원가/판매가는 변경되지 않음)
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 font-mono text-[11px]">
                <div className="p-2 rounded bg-white dark:bg-zinc-900 border border-indigo-200 dark:border-indigo-900">
                  <span className="text-zinc-400 block">Landed Cost</span>
                  <span>{curationLandedCostUsd !== null ? `$${curationLandedCostUsd.toFixed(2)}` : "미설정"}</span> →{" "}
                  <strong className="text-indigo-700 dark:text-indigo-300">${effectiveEstimatedLandedCostUsd.toFixed(2)}</strong>
                </div>
                <div className="p-2 rounded bg-white dark:bg-zinc-900 border border-indigo-200 dark:border-indigo-900">
                  <span className="text-zinc-400 block">Wholesale</span>
                  <span>{curationWholesaleUsd !== null ? `$${curationWholesaleUsd.toFixed(2)}` : "미설정"}</span> →{" "}
                  <strong className="text-indigo-700 dark:text-indigo-300">${targetPricing.recommendedWholesaleUsd.toFixed(2)}</strong>
                </div>
                <div className="p-2 rounded bg-white dark:bg-zinc-900 border border-indigo-200 dark:border-indigo-900">
                  <span className="text-zinc-400 block">SRP</span>
                  <span>{curationSrpUsd !== null ? `$${curationSrpUsd.toFixed(2)}` : "미설정"}</span> →{" "}
                  <strong className="text-indigo-700 dark:text-indigo-300">${targetPricing.recommendedSrpUsd.toFixed(2)}</strong>
                </div>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowApplyPreview(false)}
                  className="px-3 py-1 rounded border border-zinc-300 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 text-[11px] font-semibold cursor-pointer"
                >
                  취소
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onApplyRecommendedPrices({
                      wholesaleUsd: targetPricing.recommendedWholesaleUsd!,
                      srpUsd: targetPricing.recommendedSrpUsd!,
                      landedCostUsd: Number(effectiveEstimatedLandedCostUsd.toFixed(2)),
                    });
                    setShowApplyPreview(false);
                  }}
                  className="px-3.5 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700 text-[11px] font-bold cursor-pointer"
                >
                  확인 및 적용 (MAP 유지)
                </button>
              </div>
            </div>
          )}

        <div className="p-4 space-y-5">
          {/* Editable Target Margins */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs">
            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-zinc-700 dark:text-zinc-300">
                  Letusto Target Margin (%)
                </label>
                <SourceBadge source={resolvedMargins.letustoTargetMarginPct.source} />
              </div>
              <input
                type="number"
                step="0.5"
                min={0}
                max={99.9}
                placeholder={`${settings.letustoTargetMarginPct}%`}
                value={ovLetustoMargin}
                onChange={(e) => setOvLetustoMargin(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
              />
            </div>

            <div>
              <div className="flex items-center justify-between mb-1">
                <label className="font-semibold text-zinc-700 dark:text-zinc-300">
                  Retailer Target Margin (%)
                </label>
                <SourceBadge source={resolvedMargins.retailerTargetMarginPct.source} />
              </div>
              <input
                type="number"
                step="0.5"
                min={0}
                max={99.9}
                placeholder={`${settings.retailerTargetMarginPct}%`}
                value={ovRetailerMargin}
                onChange={(e) => setOvRetailerMargin(e.target.value)}
                className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
              />
            </div>

            <div className="p-3 rounded-lg border border-indigo-200 dark:border-indigo-900 bg-indigo-50/40 dark:bg-indigo-950/20">
              <div className="text-[10px] font-semibold text-indigo-700 dark:text-indigo-300">
                Recommended Wholesale ({resolvedMargins.letustoTargetMarginPct.value}% GM)
              </div>
              <div className="text-lg font-extrabold font-mono text-zinc-950 dark:text-white">
                {targetPricing.recommendedWholesaleUsd !== null
                  ? `$${targetPricing.recommendedWholesaleUsd.toFixed(2)}`
                  : "—"}
              </div>
              {targetPricing.recommendedLetustoGrossProfitUsd !== null && (
                <div className="text-[10px] text-zinc-500">
                  GP: ${targetPricing.recommendedLetustoGrossProfitUsd.toFixed(2)} ({targetPricing.recommendedLetustoActualMarginPct}%)
                </div>
              )}
            </div>

            <div className="p-3 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50/40 dark:bg-emerald-950/20">
              <div className="text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
                Recommended SRP ({resolvedMargins.retailerTargetMarginPct.value}% GM)
              </div>
              <div className="text-lg font-extrabold font-mono text-zinc-950 dark:text-white">
                {targetPricing.recommendedSrpUsd !== null
                  ? `$${targetPricing.recommendedSrpUsd.toFixed(2)}`
                  : "—"}
              </div>
              {targetPricing.recommendedRetailerGrossProfitUsd !== null && (
                <div className="text-[10px] text-zinc-500">
                  GP: ${targetPricing.recommendedRetailerGrossProfitUsd.toFixed(2)} ({targetPricing.recommendedRetailerActualMarginPct}%)
                </div>
              )}
            </div>
          </div>

          {/* Existing Prices Target Comparison */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
            <div className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40">
              <div className="text-[10px] text-zinc-500">Existing Wholesale vs Target</div>
              <div className="font-mono font-bold text-zinc-900 dark:text-white mt-0.5">
                {targetPricing.existingComparison.wholesaleUsd !== null
                  ? `$${targetPricing.existingComparison.wholesaleUsd.toFixed(2)}`
                  : "Not Set"}
              </div>
              {targetPricing.existingComparison.letustoGrossMarginPct !== null && (
                <div
                  className={`text-[11px] font-semibold mt-0.5 ${
                    targetPricing.existingComparison.letustoGrossMarginPct < 0
                      ? "text-red-600 dark:text-red-400"
                      : targetPricing.existingComparison.letustoMeetsTarget
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-amber-600 dark:text-amber-400"
                  }`}
                >
                  GM: {targetPricing.existingComparison.letustoGrossMarginPct.toFixed(1)}% (GP: $
                  {targetPricing.existingComparison.letustoGrossProfitUsd?.toFixed(2)})
                </div>
              )}
            </div>

            <div className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40">
              <div className="text-[10px] text-zinc-500">Existing SRP vs Target</div>
              <div className="font-mono font-bold text-zinc-900 dark:text-white mt-0.5">
                {targetPricing.existingComparison.srpUsd !== null
                  ? `$${targetPricing.existingComparison.srpUsd.toFixed(2)}`
                  : "Not Set"}
              </div>
              {targetPricing.existingComparison.retailerGrossMarginPct !== null && (
                <div
                  className={`text-[11px] font-semibold mt-0.5 ${
                    targetPricing.existingComparison.retailerGrossMarginPct < 0
                      ? "text-red-600 dark:text-red-400"
                      : targetPricing.existingComparison.retailerMeetsTarget
                      ? "text-emerald-600 dark:text-emerald-400"
                      : "text-amber-600 dark:text-amber-400"
                  }`}
                >
                  GM: {targetPricing.existingComparison.retailerGrossMarginPct.toFixed(1)}% (GP: $
                  {targetPricing.existingComparison.retailerGrossProfitUsd?.toFixed(2)})
                </div>
              )}
            </div>

            <div className="p-3 rounded-lg border border-zinc-200 dark:border-zinc-800 bg-zinc-50/60 dark:bg-zinc-950/40">
              <div className="text-[10px] text-zinc-500">Independent MAP Price</div>
              <div className="font-mono font-bold text-zinc-900 dark:text-white mt-0.5">
                {curationMapUsd !== null ? `$${curationMapUsd.toFixed(2)}` : "Not Set"}
              </div>
              <div className="text-[10px] text-zinc-400 mt-0.5">
                MAP는 권장가 적용 시 독립 보존됩니다.
              </div>
            </div>
          </div>

          <p className="text-[11px] text-zinc-400">{targetPricing.disclaimer}</p>

          {/* Expandable Target Cost & Reverse FOB Calculator (KSN-LC-001-R2) */}
          <div className="pt-3 border-t border-zinc-200 dark:border-zinc-800 space-y-3">
            <button
              type="button"
              onClick={() => setShowReverseFob((p) => !p)}
              className="w-full flex items-center justify-between text-xs font-bold text-zinc-800 dark:text-zinc-200 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer"
            >
              <span>🎯 목표 원가 · 역산 FOB 계산기 (소싱 협상용)</span>
              <span className="text-[11px] font-semibold text-zinc-500">
                {showReverseFob ? "접기 ▲" : "펼치기 ▼"}
              </span>
            </button>

            {showReverseFob && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-5 gap-3 text-xs items-end">
              <div>
                <label className="block font-semibold text-zinc-700 dark:text-zinc-300 mb-1">
                  Target US SRP ($)
                </label>
                <input
                  type="number"
                  step="0.01"
                  min={0.01}
                  placeholder="예: 21.50"
                  value={targetSrpInput}
                  onChange={(e) => setTargetSrpInput(e.target.value)}
                  className="w-full px-2.5 py-1.5 rounded border border-zinc-300 dark:border-zinc-700 bg-white dark:bg-zinc-950 text-zinc-900 dark:text-white"
                />
              </div>

              <div className="p-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                <div className="text-[10px] text-zinc-400">Max Wholesale</div>
                <div className="font-mono font-bold text-zinc-900 dark:text-white">
                  {reverseFob?.maxWholesaleUsd !== null && reverseFob?.maxWholesaleUsd !== undefined
                    ? `$${reverseFob.maxWholesaleUsd.toFixed(2)}`
                    : "—"}
                </div>
              </div>

              <div className="p-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                <div className="text-[10px] text-zinc-400">Max Landed Cost</div>
                <div className="font-mono font-bold text-zinc-900 dark:text-white">
                  {reverseFob?.maxLandedCostUsd !== null && reverseFob?.maxLandedCostUsd !== undefined
                    ? `$${reverseFob.maxLandedCostUsd.toFixed(2)}`
                    : "—"}
                </div>
              </div>

              <div className="p-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                <div className="text-[10px] text-zinc-400">Max Acceptable FOB</div>
                <div className="font-mono font-bold text-zinc-900 dark:text-white">
                  {reverseFob ? (
                    reverseFob.isFeasible && reverseFob.maxFobUsd !== null ? (
                      `$${reverseFob.maxFobUsd.toFixed(2)}`
                    ) : (
                      <span className="text-red-600 dark:text-red-400">Infeasible</span>
                    )
                  ) : (
                    "—"
                  )}
                </div>
              </div>

              <div className="p-2.5 rounded border border-zinc-200 dark:border-zinc-800 bg-zinc-50 dark:bg-zinc-950">
                <div className="text-[10px] text-zinc-400">Required FOB Reduction</div>
                <div className="font-mono font-bold text-zinc-900 dark:text-white">
                  {reverseFob?.isFeasible && reverseFob.requiredFobReductionUsd !== null
                    ? reverseFob.requiredFobReductionUsd > 0
                      ? `-$${reverseFob.requiredFobReductionUsd.toFixed(2)} (${reverseFob.requiredFobReductionPct?.toFixed(1)}%)`
                      : "Within Target ✓"
                    : "—"}
                </div>
              </div>
            </div>

            {reverseFob && !reverseFob.isFeasible && (
              <div className="p-2.5 rounded bg-red-50 dark:bg-red-950/30 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
                {reverseFob.issues[0]?.message}
              </div>
            )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
